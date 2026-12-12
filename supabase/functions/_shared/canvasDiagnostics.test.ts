import { CanvasUpstreamError, canvasFailure, diagnosticRef } from "./canvasDiagnostics.js";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test("native Response diagnostics preserve upstream status and origin", () => {
  const response = new Response(null, { status: 401 });
  const failure = canvasFailure(new CanvasUpstreamError(
    "https://catcourses.ucmerced.edu/api/v1/courses/123/assignment_groups?page=2", response,
  ));
  assert(failure.status === 424, "Upstream auth must be distinct from Supabase auth and internal errors");
  assert(failure.body.upstreamStatus === 401, "Keep the actual upstream status");
  assert(failure.log.endpoint === "/api/v1/courses/:courseId/assignment_groups", "Redact course IDs and queries");
  assert(failure.log.redirected === false, "Preserve native redirect metadata");
});

Deno.test("HMAC aliases work with the existing base64-encoded 32-byte secret format", async () => {
  // Synthetic configuration only. Never read or print a real encryption key.
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const secret = btoa(String.fromCharCode(...raw));
  const a = await diagnosticRef(secret, "user", ["synthetic-user"]);
  const b = await diagnosticRef(secret, "user", ["synthetic-user"]);
  const connection = await diagnosticRef(secret, "connection", ["synthetic-user"]);
  const other = await diagnosticRef(secret, "user", ["other-synthetic-user"]);
  assert(/^[0-9a-f]{24}$/.test(a), "Alias must be a 96-bit hex identifier");
  assert(a === b, "Aliases must be stable across sessions");
  assert(a !== connection && a !== other, "Aliases must separate identity and purpose");
});

Deno.test("auth challenges expose only an allowlisted category, never raw headers or descriptions", () => {
  const response = new Response(null, { status: 401, headers: {
    'WWW-Authenticate': 'Bearer realm="private-realm", error="invalid_token", error_description="synthetic-private-value"',
  } });
  // Constructed Responses have an empty URL; supply the final URL a native
  // fetch response carries so this fixture represents a direct Canvas reply.
  Object.defineProperty(response, 'url', { value: 'https://catcourses.ucmerced.edu/api/v1/users/self/profile' });
  const failure = canvasFailure(new CanvasUpstreamError('https://catcourses.ucmerced.edu/api/v1/users/self/profile', response));
  assert(failure.log.authChallengePresent === true, "Record whether Canvas challenged authentication");
  assert(failure.log.authChallengeCode === 'invalid_token', "Record only the known standard category");
  assert(failure.body.code === 'CANVAS_CREDENTIAL_REJECTED', "Distinguish an explicit same-origin credential rejection");
  const output = JSON.stringify(failure);
  assert(!output.includes('private-realm') && !output.includes('synthetic-private-value'), "Do not expose raw auth challenge contents");
  const absent = canvasFailure(new CanvasUpstreamError('https://catcourses.ucmerced.edu/api/v1/courses', new Response(null, { status: 401 })));
  assert(absent.log.authChallengePresent === false && absent.log.authChallengeCode === null, "Do not infer invalid credentials from status alone");
});
