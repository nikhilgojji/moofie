import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { auditCases } from '../fixtures/courseGradeAudit.js';

const exports = [...readFileSync('src/canvasApi.js', 'utf8').matchAll(/export (?:async )?function (\w+)/g)].map(match => match[1]);
for (const width of [390, 1280]) {
  test(`reported grades, weighted courses, extra credit and refresh-safe projections at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('https://**/*', route => route.abort());
    await page.route('**/src/supabase.js', route => route.fulfill({ contentType: 'text/javascript', body: `export const isSupabaseConfigured=true;export const supabase={auth:{getSession:async()=>({data:{session:{user:{id:'audit-test'}}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};` }));
    await page.route('**/src/pushNotifications.js', route => route.fulfill({ contentType: 'text/javascript', body: `export const getPushNotificationStatus=async()=>'unsupported';export const enablePushNotifications=async()=>{};export const disablePushNotifications=async()=>{};` }));
    await page.route('**/src/canvasApi.js', route => route.fulfill({ contentType: 'text/javascript', body:
      `window.auditDashboard=${JSON.stringify({ profile: { name: 'Synthetic student' }, courses: auditCases.map(item => item.course) })};window.auditReads=0;` + exports.map(name => name === 'loadCanvasDashboard'
        ? `export async function ${name}(){window.auditReads++;return structuredClone(window.auditDashboard);}`
        : `export function ${name}(){throw Error('Unexpected mutation: ${name}');}`).join('\n') }));
    await page.goto('/');
    for (const { course, edited, projected } of auditCases) {
      await page.getByRole('button', { name: `Open ${course.name}`, exact: true }).click();
      await expect(page.locator('.projected-label')).toHaveText('Canvas grade');
      await expect(page.locator('.large-grade strong')).toContainText(course.grade === null ? '—' : `${course.grade}%`);
      if (course.letter) await expect(page.locator('.large-grade strong')).toContainText(course.letter);
      const score = page.getByRole('spinbutton', { name: `Score for ${course.groups[0].assignments[0].title}`, exact: true });
      await score.fill(String(edited));
      await expect(page.locator('.projected-label')).toHaveText('Projected grade');
      await expect(page.locator('.large-grade strong')).toHaveText(projected);
      let resetGrade = course.grade;
      if (course.name === 'Weighted') {
        await page.getByRole('button', { name: '+ Add assignment', exact: true }).first().click();
        await page.getByPlaceholder('Assignment name').fill('Future work');
        await page.getByPlaceholder('Total pts').fill('10');
        await page.getByRole('button', { name: 'Add assignment', exact: true }).click();
        const manual = page.getByRole('spinbutton', { name: 'Score for Future work', exact: true });
        await manual.fill('0');
        await expect(page.locator('.large-grade strong')).toHaveText('94%');
        const reads = await page.evaluate(() => window.auditReads);
        await page.evaluate(id => {
          const updated = window.auditDashboard.courses.find(item => item.id === id);
          updated.grade = 92; updated.letter = 'A-';
          updated.groups[0].assignments[0].earned = 95;
          updated.assignments.find(item => item.id === updated.groups[0].assignments[0].id).earned = 95;
          window.dispatchEvent(new Event('moofie:refresh'));
        }, course.id);
        await expect.poll(() => page.evaluate(() => window.auditReads)).toBe(reads + 1);
        await expect(score).toHaveValue('110');
        await expect(manual).toHaveValue('0');
        await expect(page.locator('.large-grade strong')).toHaveText('94%');
        resetGrade = 92;
      }
      await page.getByRole('button', { name: 'Reset what-if grades' }).click();
      await expect(page.locator('.projected-label')).toHaveText('Canvas grade');
      await expect(page.locator('.large-grade strong')).toContainText(resetGrade === null ? '—' : `${resetGrade}%`);
      await expect(page.getByText('Future work', { exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (course.name === 'Reported override') {
        await expect(page.locator('.grade-source-note')).toBeVisible();
        await expect(page.locator('.grade-overview-row.overall')).toContainText('Calculated: 80 / 100 pts');
        await page.screenshot({ path: info.outputPath(`grade-source-${width}.png`), fullPage: true });
      }
      await page.goBack();
    }
  });
}
