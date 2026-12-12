import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { twoDropCourse as course } from '../fixtures/twoDropCourse.js';

const apiExports = [...readFileSync('src/canvasApi.js', 'utf8').matchAll(/export (?:async )?function (\w+)/g)].map(match => match[1]);

for (const width of [390, 1280]) {
  for (const order of ['due-date', 'api-order']) {
  test(`mixed-point drop totals agree across the course list, detail, and what-if reset at ${width}px in ${order}`, async ({ page }) => {
    // Canvas's API order need not match the grade page's due-date ordering.
    // Putting the 40-point prelab last reproduced the reported 824/920 bug.
    const displayedCourse = order === 'api-order' ? {
      ...course,
      groups: course.groups.map(group => group.id === 2 ? {
        ...group, assignments: [...group.assignments].sort((a, b) => a.points - b.points),
      } : group),
    } : course;
    await page.setViewportSize({ width, height: 900 });
    await page.route('https://**/*', route => route.abort());
    await page.route('**/src/supabase.js', route => route.fulfill({ contentType: 'text/javascript', body: `export const isSupabaseConfigured=true; export const supabase={auth:{getSession:async()=>({data:{session:{user:{id:'mixed-points-test'}}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};` }));
    await page.route('**/src/pushNotifications.js', route => route.fulfill({ contentType: 'text/javascript', body: `export const getPushNotificationStatus=async()=>'unsupported';export const enablePushNotifications=async()=>{};export const disablePushNotifications=async()=>{};` }));
    await page.route('**/src/canvasApi.js', route => route.fulfill({ contentType: 'text/javascript', body: apiExports.map(name => name === 'loadCanvasDashboard'
      ? `export async function ${name}(){return ${JSON.stringify({ courses: [displayedCourse], profile: { name: 'Synthetic student' } })};}`
      : `export function ${name}(){throw Error('Unexpected request: ${name}');}`).join('\n') }));
    await page.goto('/');
    const card = page.getByRole('button', { name: 'Open PHYS 009L', exact: true });
    await expect(card).toContainText('89.89%');
    await card.click();
    await expect(page.locator('.large-grade')).toContainText('89.89%');
    await expect(page.locator('.grade-overview-row.overall')).toContainText('854 / 950 pts');
    await expect(page.getByRole('spinbutton', { name: 'Score for Excused lab', exact: true })).toBeDisabled();
    await expect(page.getByRole('spinbutton', { name: 'Score for Excused lab', exact: true })).toHaveAttribute('placeholder', 'EX');
    await page.getByRole('button', { name: 'Show 4 categories', exact: true }).click();
    await expect(page.locator('.grade-overview-row').filter({ hasText: 'Prelabs & Surveys' })).toContainText('220 / 220 pts');
    const labs = page.locator('.assignment-group').filter({ has: page.getByRole('heading', { name: 'Lab Notebook Uploads', exact: true }) });
    await expect(labs.locator('.assignment-row.is-dropped')).toHaveCount(2);
    await expect(labs.locator('.assignment-row.is-dropped')).toHaveText([/Lab03 complete/, /Lab05/]);
    await page.getByRole('spinbutton', { name: 'Score for Lab05', exact: true }).fill('100');
    await expect(page.locator('.large-grade')).toContainText('95.40%');
    await expect(labs.locator('.assignment-row.is-dropped')).toHaveText([/Lab03 progress/, /Lab03 complete/]);
    await page.getByRole('button', { name: 'Reset what-if grades' }).click();
    await expect(page.locator('.large-grade')).toContainText('89.89%');
    await expect(page.locator('.grade-overview-row.overall')).toContainText('854 / 950 pts');
    await expect(labs.locator('.assignment-row.is-dropped')).toHaveText([/Lab03 complete/, /Lab05/]);
  });
  }
}
