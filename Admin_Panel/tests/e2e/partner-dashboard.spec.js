import fs from 'node:fs';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import { apiCall, ownerLogin, ownerToken, PASSWORD, RUN } from './helpers.js';

/** Text of every sheet + shared strings inside an .xlsx (a zip): enough to check what the report says. */
function xlsxText(buf) {
  const out = {};
  let eocd = buf.length - 22;
  while (eocd > 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let at = buf.readUInt32LE(eocd + 16);
  for (let i = 0, n = buf.readUInt16LE(eocd + 10); i < n; i++) {
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), comment = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out[name] = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
    at += 46 + nameLen + extra + comment;
  }
  return out;
}

/**
 * Master Admin → Partner dashboard (owner only, skills/partner-visits), against the LOCAL backend: a partner logs two
 * visits today (one interested, one follow-up) → the dashboard counts them, the "All partners" table has a row with
 * every column, search narrows it, and Today’s / All-time / this-view reports download a CSV with the summary, the
 * partner row and each visit (Excel: Summary, Partners, Leads, Registered societies, Planned visits); each partner row has
 * its own Excel report. Sidebar order: Dashboard → Societies → Partners → Vendors.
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
  const heads = await table.locator('thead th').allTextContents();
  expect(heads.slice(0, 4).map((h) => h.trim())).toEqual(['Partner', 'Total leads', 'Confirmed', 'Registered']);
  for (const h of ['Interested', 'Today', 'Open', 'Overdue', 'Last visit', 'Earned', 'Balance', 'Report']) await expect(table.locator('thead')).toContainText(h);
  await expect(row.locator('td').nth(1)).toHaveText('2'); // total leads
  await expect(page.getByTestId('outcome-list')).toContainText('Interested');

  // Search narrows the table to this partner.
  await page.getByPlaceholder('Search name or email…').fill(`Dash Ravi ${RUN}`);
  await expect(table.locator('tbody tr')).toHaveCount(1);

  const download = async (target) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), (typeof target === 'string' ? page.getByTestId(target) : target).click()]);
    const buf = fs.readFileSync(await dl.path());
    fs.writeFileSync(`test-results/${dl.suggestedFilename()}`, buf); // kept to open in Excel
    const files = xlsxText(buf);
    return { name: dl.suggestedFilename(), files, text: Object.values(files).join('\n') };
  };
  const today = await download('report-today');
  expect(today.name).toMatch(/^nivasa-partners-today-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(today.files['xl/workbook.xml']).toMatch(/name="Summary".*name="Partners".*name="Leads".*name="Registered societies".*name="Planned visits"/s);
  for (const t of [name, `Lotus Court ${RUN}`, `Palm Grove ${RUN}`, 'Wants a demo, call =SUM(1)', 'Total leads', 'Confirmed', 'Registered', 'What the words mean', 'Partner found it', 'Open map']) expect(today.text).toContain(t.replace(/&/g, '&amp;'));
  expect(today.text).toMatch(/HYPERLINK\((&quot;|")https:\/\/www\.google\.com\/maps\?q=18\.5204,73\.8567/);
  expect(today.text).not.toMatch(/<f>[^<]*SUM/); // a note is never a formula
  const all = await download('report-all');
  expect(all.name).toMatch(/^nivasa-partners-all-time-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(all.text).toContain(name);
  expect(all.text).toMatch(/Leads — societies visited \(\d+\)/);
  const view = await download('report-range');
  expect(view.name).toMatch(/^nivasa-partners-today-/);
  // One partner's own report (from the row).
  const mine = await download(row.getByTestId('partner-report'));
  expect(mine.name).toMatch(new RegExp(`^nivasa-partner-dash-ravi-${RUN.toLowerCase()}-today-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
  expect(mine.files['xl/workbook.xml']).not.toContain('name="Partners"');
  for (const t of [`NIVASA partner report — ${name}`, email, 'Leads — societies visited (2)', `Lotus Court ${RUN}`]) expect(mine.text).toContain(t);

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.screenshot({ path: 'test-results/partner-dashboard-1366.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/partner-dashboard-390.png', fullPage: true });
});
