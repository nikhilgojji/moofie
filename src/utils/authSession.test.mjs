import test from 'node:test';
import assert from 'node:assert/strict';
import { observeAuthSession } from './authSession.js';
import { recoverCanvasRead, resetCanvasSync } from './canvasSync.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const session = id => ({ user: { id } });
function authHarness() {
  let emit, finish, reject, unsubscribed = false;
  const initial = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  return {
    auth: {
      onAuthStateChange(callback) { emit = callback; return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } }; },
      getSession: () => initial,
    },
    emit: (event, value) => emit(event, value),
    finish: value => finish({ data: { session: value } }), reject: error => reject(error),
    unsubscribed: () => unsubscribed,
  };
}

test('same-user sign-in and refresh preserve an in-flight Canvas read; account changes invalidate it', async () => {
  const h = authHarness(), changes = [];
  const stop = observeAuthSession(h.auth, (_session, changed) => { changes.push(changed); if (changed) resetCanvasSync(); });
  h.emit('INITIAL_SESSION', session('A'));
  let finish;
  const pending = recoverCanvasRead('dashboard', {}, () => new Promise(resolve => { finish = resolve; }));
  await tick();
  h.emit('SIGNED_IN', session('A'));
  h.emit('TOKEN_REFRESHED', session('A'));
  finish({ courses: [] });
  assert.deepEqual(await pending, { courses: [] });
  assert.deepEqual(changes, [true, false, false]);
  const oldRead = recoverCanvasRead('dashboard', {}, () => new Promise(resolve => { finish = resolve; }));
  await tick();
  h.emit('SIGNED_IN', session('B'));
  finish({ courses: ['old'] });
  await assert.rejects(oldRead, /account changed/);
  stop();
});

test('late initial restoration cannot overwrite a newer event; cleanup ignores pending results', async () => {
  const h = authHarness(), seen = [];
  const stop = observeAuthSession(h.auth, (value, changed) => seen.push([value?.user?.id ?? null, changed]));
  await tick();
  h.emit('SIGNED_IN', session('B'));
  h.finish(session('A'));
  await tick();
  assert.deepEqual(seen, [['B', true]]);
  h.emit('SIGNED_OUT', null);
  h.emit('SIGNED_OUT', null);
  assert.deepEqual(seen.slice(1), [[null, true], [null, false]]);
  stop();
  h.emit('SIGNED_IN', session('C'));
  assert.equal(seen.length, 3);
  assert.equal(h.unsubscribed(), true);
});

test('restoration failure resolves to signed-out instead of leaving auth loading indefinitely', async () => {
  const h = authHarness(), seen = [];
  const stop = observeAuthSession(h.auth, (value, changed) => seen.push([value, changed]));
  h.reject(Error('storage unavailable'));
  await tick();
  assert.deepEqual(seen, [[null, true]]);
  stop();
});
