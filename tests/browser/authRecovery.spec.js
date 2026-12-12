import { test, expect } from '@playwright/test';

const dashboard = { courses: [], profile: { name: 'Test student' } };
async function setup(page) {
  await page.route('https://**/*', route => route.abort());
  await page.route('**/src/supabase.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    export const isSupabaseConfigured = true;
    const listeners = new Set();
    let session = { user: { id: 'A' } };
    window.canvasCalls = [];
    window.emitAuth = (event, id) => {
      session = id ? { user: { id } } : null;
      for (const listener of listeners) listener(event, session);
    };
    export const supabase = {
      auth: {
        getSession: async () => ({ data: { session } }),
        onAuthStateChange: listener => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; },
      },
      functions: { invoke: (_name, options) => new Promise(resolve => window.canvasCalls.push({ action: options.body.action, resolve })) },
    };
  ` }));
  await page.route('**/src/pushNotifications.js', route => route.fulfill({ contentType: 'text/javascript', body: `export const getPushNotificationStatus=async()=>'unsupported';export const enablePushNotifications=async()=>{};export const disablePushNotifications=async()=>{};` }));
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.canvasCalls?.length)).toBe(1);
}

for (const width of [390, 1280]) {
  test(`same-user auth events preserve in-flight reads and never restore the skeleton after failure at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await setup(page);
    await page.evaluate(() => {
      window.emitAuth('SIGNED_IN', 'A');
      window.emitAuth('TOKEN_REFRESHED', 'A');
    });
    await page.evaluate(data => window.canvasCalls[0].resolve({ data }), dashboard);
    await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.canvasCalls.length)).toBe(1);
    await page.evaluate(() => {
      localStorage.removeItem('moofie-dashboard-cache');
      window.emitAuth('SIGNED_IN', 'A');
      window.emitAuth('TOKEN_REFRESHED', 'A');
    });
    await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.canvasCalls.length)).toBe(1);
  });
}

test('same-user refresh after an upstream auth failure leaves an actionable error, without retrying or restoring', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => window.canvasCalls[0].resolve({ error: {
    message: 'Edge function returned an error', context: new Response(JSON.stringify({ error: 'Canvas returned HTTP 401 for this request.', code: 'CANVAS_UPSTREAM_AUTH', upstreamStatus: 401, retryable: false }), { status: 424 }),
  } }));
  await expect(page.getByRole('heading', { name: 'Canvas could not load yet' })).toBeVisible();
  await page.evaluate(() => { window.emitAuth('TOKEN_REFRESHED', 'A'); window.emitAuth('SIGNED_IN', 'A'); });
  await expect(page.getByRole('heading', { name: 'Canvas could not load yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check Canvas now' })).toBeVisible();
  expect(await page.evaluate(() => window.canvasCalls.length)).toBe(1);
});

test('account switch starts a new read and old completion cannot change its loading state or cache', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => window.emitAuth('SIGNED_IN', 'B'));
  await expect.poll(() => page.evaluate(() => window.canvasCalls.length)).toBe(2);
  await page.evaluate(data => window.canvasCalls[0].resolve({ data }), dashboard);
  await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('moofie-dashboard-cache'))).toBeNull();
  await page.evaluate(data => window.canvasCalls[1].resolve({ data }), dashboard);
  await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('moofie-dashboard-cache')).userId)).toBe('B');
});

test('sign-out followed by the same account signing in starts a new load even when events are batched', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    window.emitAuth('SIGNED_OUT', null);
    window.emitAuth('SIGNED_IN', 'A');
  });
  await expect.poll(() => page.evaluate(() => window.canvasCalls.length)).toBe(2);
  await page.evaluate(data => {
    window.canvasCalls[0].resolve({ data });
    window.canvasCalls[1].resolve({ data });
  }, dashboard);
  await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toBeVisible();
});

test('confirmed credential rejection pauses automatic checks and permits validated recovery without disconnecting', async ({ page }) => {
  await page.clock.install();
  await setup(page);
  await page.evaluate(() => window.canvasCalls[0].resolve({ error: {
    message: 'Edge function returned an error', context: Response.json({ error: 'Canvas rejected the access token for CatCourses.', code: 'CANVAS_CREDENTIAL_REJECTED', upstreamStatus: 401, retryable: false }, { status: 424 }),
  } }));
  await expect(page.getByRole('heading', { name: 'Canvas access needs attention' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.clock.fastForward(125000);
  expect(await page.evaluate(() => window.canvasCalls.length)).toBe(1);
  await page.getByRole('button', { name: 'Update Canvas token', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Update your CatCourses token' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel token update' }).click();
  await expect(page.getByRole('heading', { name: 'Canvas access needs attention' })).toBeVisible();
  expect(await page.evaluate(() => window.canvasCalls.length)).toBe(1);
  await page.getByRole('button', { name: 'Update Canvas token', exact: true }).click();
  await page.locator('.token-field input').fill('synthetic-invalid-token');
  await page.getByRole('button', { name: 'Validate and update token' }).click();
  await expect.poll(() => page.evaluate(() => window.canvasCalls.length)).toBe(2);
  await page.evaluate(() => window.canvasCalls[1].resolve({ error: {
    message: 'SDK error', context: Response.json({ error: 'Replacement token was rejected.', code: 'CANVAS_CREDENTIAL_REJECTED', retryable: false }, { status: 424 }),
  } }));
  await expect(page.getByText('Replacement token was rejected.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Update your CatCourses token' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('moofie-dashboard-cache'))).toBeNull();
  await page.locator('.token-field input').fill('synthetic-active-token');
  await page.getByRole('button', { name: 'Validate and update token' }).click();
  await expect.poll(() => page.evaluate(() => window.canvasCalls.length)).toBe(3);
  await page.evaluate(data => window.canvasCalls[2].resolve({ data }), dashboard);
  await expect(page.getByRole('heading', { name: 'My grades', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.canvasCalls.map(call => call.action))).toEqual(['dashboard', 'connect', 'connect']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('moofie-dashboard-cache')).userId)).toBe('A');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => page.evaluate(() => window.canvasCalls.length)).toBe(4);
  await page.evaluate(data => window.canvasCalls[3].resolve({ data }), dashboard);
});

test('generic Canvas authorization failures never offer credential replacement', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => window.canvasCalls[0].resolve({ error: {
    message: 'SDK error', context: Response.json({ error: 'Canvas returned HTTP 401 for this request.', code: 'CANVAS_UPSTREAM_AUTH', upstreamStatus: 401, retryable: false }, { status: 424 }),
  } }));
  await expect(page.getByRole('heading', { name: 'Canvas could not load yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update Canvas token' })).toHaveCount(0);
});
