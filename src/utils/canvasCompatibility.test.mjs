import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CanvasUpstreamError, canvasFailure } from '../../supabase/functions/_shared/canvasDiagnostics.js';
import { retryableCanvasError } from './canvasSync.js';

const source = readFileSync(new URL('../canvasApi.js', import.meta.url), 'utf8');
const invokeSource = source.slice(source.indexOf('async function invokeCanvasFunction('), source.indexOf('// Fetch the connected'));
function newClient(result) {
  return new Function('supabase', 'withTimeout', invokeSource + '\nreturn invokeCanvasFunction;')(
    { functions: { invoke: async () => result } }, value => value,
  )('dashboard');
}

// Snapshot of the pre-rollout client's error handling. Keep this fixed so the
// test continues to cover deployed old tabs after the new version is committed.
async function oldClient(result) {
  const { data, error } = result;
  if (error) {
    let message = error.message;
    try { const details = await error.context?.json(); message = details?.error || message; } catch { /* retain SDK message */ }
    const failure = new Error(message || 'Moofie could not reach the server.');
    failure.status = error.context?.status;
    throw failure;
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
function oldRetryable(error) {
  const message = String(error?.message || '');
  if (/(401|403|404)|token|sign in|locked|permission|not available/i.test(message)) return false;
  return [408, 429, 500, 502, 503, 504].includes(error?.status) || /network|fetch|timeout|timed? out|too long|failed to send|\b(408|429|500|502|503|504)\b|comparison/i.test(message);
}
const upstream = status => canvasFailure(new CanvasUpstreamError('https://canvas.test/api/v1/courses', { status, redirected: false, url: 'https://canvas.test/api/v1/courses' }));

test('old/new clients handle old/new upstream authentication errors throughout rollout', async () => {
  const oldResponse = { status: 500, body: { error: 'Canvas rejected this token.' } };
  const challenged = canvasFailure(new CanvasUpstreamError('https://canvas.test/api/v1/courses', {
    status: 401, redirected: false, url: 'https://canvas.test/api/v1/courses', headers: new Headers({ 'WWW-Authenticate': 'Bearer realm="Canvas"' }),
  }));
  for (const [client, retry] of [[oldClient, oldRetryable], [newClient, retryableCanvasError]]) {
    for (const response of [oldResponse, upstream(401), upstream(403), challenged]) {
      const context = Response.json(response.body, { status: response.status });
      await assert.rejects(client({ error: { message: 'SDK error', context } }), error => {
        assert.equal(error.message, response.body.error);
        assert.equal(error.status, response.status);
        assert.equal(retry(error), false);
        return true;
      });
    }
    const data = { profile: { name: 'Synthetic student' }, courses: [], _sync: { source: 'Canvas' } };
    assert.equal(await client({ data }), data);
    assert.deepEqual(await client({ data: { connected: false } }), { connected: false });
  }
});

test('new client preserves machine-readable diagnostics and supports legacy transient errors', async () => {
  for (const response of [{ status: 500, body: { error: 'Canvas request failed (503).' } }, upstream(503)]) {
    await assert.rejects(newClient({ error: { message: 'SDK error', context: Response.json({ ...response.body, requestId: 'safe-test-id' }, { status: response.status }) } }), error => {
      assert.equal(retryableCanvasError(error), true);
      assert.equal(error.requestId, 'safe-test-id');
      if (response.body.code) {
        assert.equal(error.upstreamStatus, 503);
        assert.equal(error.code, 'CANVAS_UPSTREAM_ERROR');
      }
      return true;
    });
  }
});
