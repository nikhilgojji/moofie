import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { CanvasUpstreamError, canvasFailure, diagnosticRef, canvasEndpoint } from '../../supabase/functions/_shared/canvasDiagnostics.js';
import { isExcludedCourse, numericScore, submissionScore } from '../../supabase/functions/_shared/gradeData.js';
import { retryableCanvasError } from './canvasSync.js';

const source = readFileSync(new URL('../../supabase/functions/canvas/index.ts', import.meta.url), 'utf8');
const compiled = stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm, ''));
const token = 'synthetic-private-credential';
const user = { id: 'synthetic-private-user', email: 'private-student@example.test' };
const secret = btoa('01234567890123456789012345678901');

async function harness({ status = 401, userId = user.id, updatedAt = '2026-11-01', internal = false, signedIn = true, network = false, invalidJson = false, action = 'dashboard', challenge = false } = {}) {
  const logs = [];
  const writes = [];
  let handler;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('01234567890123456789012345678901'), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
  const connection = {
    canvas_url: 'https://catcourses.ucmerced.edu', created_at: '2026-10-01', updated_at: updatedAt,
    encrypted_token: btoa(String.fromCharCode(...new Uint8Array(encrypted))), token_iv: btoa(String.fromCharCode(...iv)),
  };
  const db = {
    rpc: async () => ({ data: true }),
    auth: { getUser: async () => ({ data: { user: signedIn ? { ...user, id: userId } : null } }) },
    from: () => ({ upsert: async value => { writes.push(value); return {}; }, select: () => ({ eq: () => ({ maybeSingle: async () => {
      if (internal) throw { message: token, details: user.email, request: { Authorization: token } };
      return { data: connection };
    } }) }) }),
  };
  const Deno = { env: { get: name => ({ SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'test-anon', SUPABASE_SERVICE_ROLE_KEY: 'test-service', TOKEN_ENCRYPTION_KEY: secret })[name] }, serve: callback => { handler = callback; } };
  const mockFetch = async url => {
    if (!String(url).includes('/profile')) return Response.json([]);
    if (network) throw Error('Network failure with private URL: ' + token);
    const response = new Response(invalidJson ? '<html>Private login page</html>' : JSON.stringify({ privateStudentData: user.email }), { status, headers: challenge ? { 'WWW-Authenticate': 'Bearer realm="Canvas"' } : {} });
    Object.defineProperties(response, { redirected: { value: !challenge }, url: { value: challenge ? 'https://catcourses.ucmerced.edu/api/v1/users/self/profile' : 'https://login.example.test/private?secret=' + token } });
    return response;
  };
  new Function('createClient', 'Deno', 'CanvasUpstreamError', 'canvasFailure', 'diagnosticRef', 'isExcludedCourse', 'numericScore', 'submissionScore', 'fetch', 'console', compiled)(
    () => db, Deno, CanvasUpstreamError, canvasFailure, diagnosticRef, isExcludedCourse, numericScore, submissionScore, mockFetch,
    { info: (event, fields) => logs.push({ event, ...fields }), warn: (event, fields) => logs.push({ event, ...fields }), error: (event, fields) => logs.push({ event, ...fields }) },
  );
  const response = await handler(new Request('https://edge.example.test/functions/v1/canvas', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic-supabase-value', 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(action === 'connect' ? { canvasUrl: 'https://catcourses.ucmerced.edu', token } : {}) }),
  }));
  return { response, body: await response.json(), logs, connection, writes };
}

test('real handler preserves upstream 401/403 separately from Supabase 401 and internal 500', async () => {
  for (const status of [401, 403]) {
    const result = await harness({ status });
    assert.equal(result.response.status, 424);
    assert.equal(result.body.upstreamStatus, status);
    assert.equal(result.body.retryable, false);
    assert.equal(result.body.requestId, result.response.headers.get('X-Request-Id'));
    const failure = result.logs.find(log => log.event === 'Canvas function failed');
    assert.equal(failure.endpoint, '/api/v1/users/self/profile');
    assert.equal(failure.upstreamStatus, status);
    assert.equal(failure.redirected, true);
    assert.equal(failure.finalOrigin, 'https://login.example.test');
    const serialized = JSON.stringify({ body: result.body, logs: result.logs });
    for (const privateValue of [token, user.id, user.email, result.connection.encrypted_token, result.connection.token_iv, 'Authorization', 'synthetic-supabase-value', '?secret=']) {
      assert.equal(serialized.includes(privateValue), false, privateValue);
    }
  }
  const internal = await harness({ internal: true });
  assert.equal(internal.response.status, 500);
  assert.equal(internal.body.code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(internal).includes(token), false);
  const unauthenticated = await harness({ signedIn: false });
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(unauthenticated.body.code, 'SUPABASE_AUTH_REQUIRED');
});

test('separate sessions correlate by user, connection, and revision without credential fingerprints', async () => {
  const a = (await harness()).logs[0];
  const b = (await harness()).logs[0];
  assert.notEqual(a.requestId, b.requestId);
  for (const field of ['userRef', 'connectionRef', 'connectionRevision']) {
    assert.match(a[field], /^[0-9a-f]{24}$/);
    assert.equal(a[field], b[field]);
  }
  const other = (await harness({ userId: 'another-user' })).logs[0];
  assert.notEqual(a.userRef, other.userRef);
  assert.notEqual(a.connectionRef, other.connectionRef);
  const updated = (await harness({ updatedAt: '2026-12-01' })).logs[0];
  assert.equal(a.connectionRef, updated.connectionRef);
  assert.notEqual(a.connectionRevision, updated.connectionRevision);
});

test('endpoint templates remove IDs and queries; transient upstream errors retain bounded retry eligibility', () => {
  assert.equal(canvasEndpoint('https://canvas.test/api/v1/courses/98765/assignment_groups?page=2&secret=private'), '/api/v1/courses/:courseId/assignment_groups');
  assert.equal(canvasEndpoint('https://canvas.test/private-student-path'), 'other');
  for (const status of [401, 403, 404, 429, 503]) {
    const error = new CanvasUpstreamError('https://canvas.test/api/v1/courses', { status, redirected: false, url: 'https://canvas.test/api/v1/courses' });
    const failure = canvasFailure(error);
    assert.equal(failure.status, [401, 403].includes(status) ? 424 : 502);
    assert.equal(retryableCanvasError({ ...failure.body, status: failure.status }), [429, 503].includes(status));
  }
});

test('each failed upstream attempt is correlated; network failures expose no raw exception', async () => {
  const transient = await harness({ status: 503 });
  assert.equal(transient.response.status, 502);
  assert.equal(transient.body.retryable, true);
  const attempts = transient.logs.filter(log => log.event === 'Canvas upstream request failed');
  assert.deepEqual(attempts.map(log => log.attempt), [1, 2]);
  assert.ok(attempts.every(log => log.requestId === transient.body.requestId && log.upstreamStatus === 503));
  const network = await harness({ network: true });
  assert.equal(network.response.status, 502);
  assert.equal(network.body.code, 'CANVAS_NETWORK_ERROR');
  assert.equal(network.body.upstreamStatus, null);
  const failure = network.logs.find(log => log.event === 'Canvas function failed');
  assert.equal(failure.redirected, null);
  assert.equal(failure.finalOrigin, null);
  assert.equal(JSON.stringify({ logs: network.logs, body: network.body }).includes(token), false);
});

test('a redirect landing on HTML with HTTP 200 is diagnosed as an upstream response error, not invalid authentication', async () => {
  const result = await harness({ status: 200, invalidJson: true });
  assert.equal(result.response.status, 502);
  assert.equal(result.body.upstreamStatus, 200);
  assert.equal(result.body.code, 'CANVAS_INVALID_RESPONSE');
  assert.equal(result.body.retryable, false);
  const failure = result.logs.find(log => log.event === 'Canvas function failed');
  assert.equal(failure.endpoint, '/api/v1/users/self/profile');
  assert.equal(failure.redirected, true);
  assert.equal(failure.finalOrigin, 'https://login.example.test');
  assert.equal(JSON.stringify(result.logs).includes('Private login page'), false);
});

test('response challenges distinguish token and scope failures without exposing authentication headers', () => {
  for (const category of ['invalid_token', 'insufficient_scope', 'invalid_request', 'unknown-private-category']) {
    const response = new Response(null, { status: 401, headers: {
      'WWW-Authenticate': `Bearer realm="private-realm", error="${category}", error_description="${token}"`,
    } });
    const failure = canvasFailure(new CanvasUpstreamError('https://canvas.test/api/v1/courses', response));
    assert.equal(failure.log.authChallengePresent, true);
    assert.equal(failure.log.authChallengeCode, category === 'unknown-private-category' ? null : category);
    const serialized = JSON.stringify(failure);
    for (const privateValue of [token, 'private-realm', 'unknown-private-category']) assert.equal(serialized.includes(privateValue), false);
  }
  const network = canvasFailure(new CanvasUpstreamError('https://canvas.test/api/v1/courses'));
  assert.equal(network.log.authChallengePresent, null);
  assert.equal(network.log.authChallengeCode, null);
});

test('credential recovery is offered only for a direct Canvas Bearer rejection, never scope or redirect errors', () => {
  const origin = 'https://catcourses.ucmerced.edu';
  for (const [challenge, redirected, finalOrigin, rejected] of [
    ['Bearer realm="Canvas"', false, origin, true],
    ['Bearer error="invalid_token"', false, origin, true],
    ['Bearer error="insufficient_scope"', false, origin, false],
    ['Bearer error="invalid_request"', false, origin, false],
    ['Bearer error="unknown_reason"', false, origin, false],
    ['Basic realm="other"', false, origin, false],
    ['', false, origin, false],
    ['Bearer realm="Canvas"', true, origin, false],
    ['Bearer realm="Canvas"', false, 'https://other.test', false],
  ]) {
    const failure = canvasFailure(new CanvasUpstreamError(origin + '/api/v1/courses', {
      status: 401, redirected, url: finalOrigin + '/api/v1/courses', headers: new Headers(challenge ? { 'WWW-Authenticate': challenge } : {}),
    }));
    assert.equal(failure.body.code === 'CANVAS_CREDENTIAL_REJECTED', rejected);
    assert.equal(failure.body.retryable, false);
  }
});

test('invalid replacement never overwrites a saved connection; successful validation encrypts before upsert', async () => {
  const failed = await harness({ action: 'connect', status: 401, challenge: true });
  assert.equal(failed.body.code, 'CANVAS_CREDENTIAL_REJECTED');
  assert.equal(failed.writes.length, 0);
  const passed = await harness({ action: 'connect', status: 200 });
  assert.equal(passed.response.status, 200);
  assert.equal(passed.writes.length, 1);
  assert.ok(passed.writes[0].encrypted_token);
  assert.notEqual(passed.writes[0].encrypted_token, token);
  assert.equal(Object.hasOwn(passed.writes[0], 'token'), false);
});
