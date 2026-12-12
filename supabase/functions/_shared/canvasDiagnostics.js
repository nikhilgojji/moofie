// Allowlisted endpoint labels only: never log URL query strings, numeric course
// IDs, response bodies, headers, credentials, or arbitrary error objects.
export function canvasEndpoint(url) {
  const path = new URL(url).pathname;
  if (path === '/api/v1/users/self/profile') return path;
  if (path === '/api/v1/courses') return path;
  if (/^\/api\/v1\/courses\/\d+\/assignment_groups$/.test(path)) {
    return '/api/v1/courses/:courseId/assignment_groups';
  }
  return 'other';
}

export class CanvasUpstreamError extends Error {
  /**
   * @param {string | URL} url
   * @param {(Pick<Response, 'status' | 'redirected' | 'url'> & Partial<Pick<Response, 'headers'>>) | null} response
   * @param {{ invalidResponse?: boolean }} options
   */
  constructor(url, response = null, { invalidResponse = false } = {}) {
    const upstreamStatus = response?.status ?? null;
    super(invalidResponse ? 'Canvas returned an unexpected response.' : upstreamStatus === 401
      ? 'Canvas returned HTTP 401 for this request.'
      : upstreamStatus === null ? 'Canvas could not be reached.' : `Canvas request failed (${upstreamStatus}).`);
    this.endpoint = canvasEndpoint(url);
    this.upstreamStatus = upstreamStatus;
    this.redirected = response?.redirected ?? null;
    this.finalOrigin = response?.url ? new URL(response.url).origin : null;
    // Canvas distinguishes invalid credentials from resource authorization
    // with WWW-Authenticate. Never retain or log the header or descriptions;
    // only extract the presence and the standard, allowlisted OAuth error.
    const challenge = response?.headers?.get('WWW-Authenticate');
    this.authChallengePresent = response ? Boolean(challenge) : null;
    const challengeCode = challenge?.match(/\berror\s*=\s*"(invalid_token|insufficient_scope|invalid_request)"/i)?.[1]?.toLowerCase();
    this.authChallengeCode = challengeCode ?? null;
    // Only treat a direct, same-origin Canvas Bearer challenge as a rejected
    // credential. Redirects, missing challenges, scopes, and malformed requests
    // must not send users through credential replacement.
    const credentialRejected = upstreamStatus === 401 && !this.redirected
      && this.finalOrigin === new URL(url).origin && /^\s*Bearer\b/i.test(challenge || '')
      && (challengeCode === 'invalid_token' || !/\berror\s*=/i.test(challenge || ''));
    this.code = invalidResponse ? 'CANVAS_INVALID_RESPONSE' : upstreamStatus === 401 ? 'CANVAS_UPSTREAM_AUTH'
      : upstreamStatus === 403 ? 'CANVAS_UPSTREAM_FORBIDDEN'
      : upstreamStatus === null ? 'CANVAS_NETWORK_ERROR' : 'CANVAS_UPSTREAM_ERROR';
    if (!invalidResponse && credentialRejected) {
      this.code = 'CANVAS_CREDENTIAL_REJECTED';
      this.message = 'Canvas rejected the access token for CatCourses. Use an active token issued by CatCourses to restore access.';
    }
    this.retryable = !invalidResponse && (upstreamStatus === null || [408, 429, 500, 502, 503, 504].includes(upstreamStatus));
  }
}

export function canvasFailure(error) {
  if (error instanceof CanvasUpstreamError) {
    return {
      status: [401, 403].includes(error.upstreamStatus) ? 424 : 502,
      body: { error: error.message, code: error.code, upstreamStatus: error.upstreamStatus, retryable: error.retryable },
      log: { code: error.code, endpoint: error.endpoint, upstreamStatus: error.upstreamStatus, redirected: error.redirected, finalOrigin: error.finalOrigin, authChallengePresent: error.authChallengePresent, authChallengeCode: error.authChallengeCode },
    };
  }
  return {
    status: 500,
    body: { error: 'Unexpected server error.', code: 'INTERNAL_ERROR', retryable: false },
    log: { code: 'INTERNAL_ERROR' },
  };
}

// Domain-separated HMACs identify the user, row, and row revision without
// logging raw user IDs or fingerprinting any Canvas credential. Reuse the
// existing high-entropy encryption secret; rotating it changes these aliases.
export async function diagnosticRef(secret, kind, values) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(JSON.stringify(['moofie-diagnostics-v1', kind, ...values])));
  return Array.from(new Uint8Array(signature).slice(0, 12), byte => byte.toString(16).padStart(2, '0')).join('');
}
