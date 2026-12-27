import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { apiCall, ownerLogin, ownerToken, PASSWORD, RUN } from './helpers.js';

/**
 * Master Admin → Partner dashboard (owner only, skills/partner-visits), against the LOCAL backend: a partner logs two
 * visits today (one interested, one follow-up) → the dashboard counts them, the "All partners" table has a row with
 * every column, search narrows it, and Today’s / All-time / this-view reports download a CSV with the summary, the
 * partner row and each visit. Sidebar order: Dashboard → Societies → Partners → Vendors.
 */
test('owner sees partner insights, the partners table and downloads reports', async ({ page }) => {
  const T = await ownerToken();
  const email = `dash.e2e.${RUN.toLowerCase()}@nivasa.local`;
  const name = `Dash Ravi ${RUN}`;
  await apiCall('POST', '/platform/subadmins', { token: T, body: { name, email, password: PASSWORD, permissions: ['dashboard.view'] } });
  const PT = (await apiCall('POST', '/auth/admin/login', { body: { email, password: PASSWORD } })).accessToken;
  const spot = { lat: 18.5204, lng: 73.8567 };
  await apiCall('POST', '/platform/my-visits', { token: PT, body: { societyName: `Lotus Court ${RUN}`, location: spot, outcome: 'interested', note: 'Wants a demo, call =SUM(1)' } });
  await apiCall('POST', '/platform/my-visits', { token: PT, body: { societyName: `Palm Grove ${RUN}`, location: spot, outcome: 'follow_up' } });

  await ownerLogin(page);
  // Sidebar sections in the asked order.
  const sections = await page.locator('.sidebar-header-title').allInnerTexts();
  const order = ['Societies', 'Partners', 'Vendors'].map((s) => sections.findIndex((x) => x.trim().toLowerCase() === s.toLowerCase()));
  expect(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], `sections: ${sections.join(' | ')}`).toBeTruthy();

  await page.goto('/admin/partner-dashboard');
  await expect(page.getByTestId('partner-dashboard')).toBeVisible();
  await page.getByTestId('insights-range').selectOption('today');
  await expect(page.getByTestId('metric-today')).not.toContainText(/^\s*0\s*$/);
  const table = page.getByTestId('partners-table');
  const row = table.locator('tr').filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(email);
  for (const h of ['Today', 'Visited', 'Open', 'Overdue', 'Interested', 'Last visit', 'Earned', 'Balance']) await expect(table.locator('thead')).toContainText(h);
  await expect(page.getByTestId('outcome-list')).toContainText('Interested');

  // Search narrows the table to this partner.
  await page.getByPlaceholder('Search name or email…').fill(`Dash Ravi ${RUN}`);
  await expect(table.locator('tbody tr')).toHaveCount(1);

  const download = async (testId) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
    const text = fs.readFileSync(await dl.path(), 'utf8');
    return { name: dl.suggestedFilename(), text };
  };
  const today = await download('report-today');
  expect(today.name).toMatch(/^nivasa-partners-today-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(today.text).toContain(name);
  expect(today.text).toContain(`Lotus Court ${RUN}`);
  expect(today.text).toContain(`Palm Grove ${RUN}`);
  expect(today.text).toContain('Wants a demo, call =SUM(1)');
  expect(today.text).not.toMatch(/(^|,)=SUM/m); // formula text never starts a cell
  const all = await download('report-all');
  expect(all.name).toMatch(/^nivasa-partners-all-time-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(all.text).toContain(name);
  expect(all.text).toMatch(/Visits \(\d+\)/);
  const view = await download('report-range');
  expect(view.name).toMatch(/^nivasa-partners-today-/);

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.screenshot({ path: 'test-results/partner-dashboard-1366.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/partner-dashboard-390.png', fullPage: true });
});
