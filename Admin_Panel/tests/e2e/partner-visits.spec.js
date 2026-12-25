import { expect, test } from '@playwright/test';
import { apiCall, expectToast, ownerLogin, ownerToken, PASSWORD, RUN } from './helpers.js';

/**
 * Master Admin → Partner visits (area `visits`, skills/partner-visits), against the LOCAL backend: empty form shows
 * errors in place → owner assigns a visit with a planned spot → the partner marks it visited from the app (API, with
 * GPS ≈300 m away + note) → the list shows the outcome, note and distance; the drawer shows both map points →
 * owner cancels a second visit with a reason.
 */
test('owner assigns visits and sees the partner’s report', async ({ page }) => {
  const T = await ownerToken();
  const email = `visit.e2e.${RUN.toLowerCase()}@nivasa.local`;
  const partner = await apiCall('POST', '/platform/subadmins', { token: T, body: { name: `Field Asha ${RUN}`, email, password: PASSWORD, permissions: ['dashboard.view'] } });
  const PT = (await apiCall('POST', '/auth/admin/login', { body: { email, password: PASSWORD } })).accessToken;
  const society = `Reed Rose ${RUN}`;

  await ownerLogin(page);
  await page.goto('/admin/partner-visits');
  await expect(page.getByTestId('visits-page')).toBeVisible();
  await page.getByTestId('visit-assign').click();
  await page.getByTestId('visit-save').click();
  const form = page.getByTestId('visit-form');
  await expect(form.getByText('Choose the partner who should visit')).toBeVisible();
  await expect(form.getByText(/Enter the society name/)).toBeVisible();

  await page.getByTestId('visit-partner').selectOption(partner._id);
  await page.getByTestId('visit-society').fill(society);
  await page.getByTestId('visit-address').fill('FC Road, Pune');
  await page.getByTestId('location-lat').fill('18.5204');
  await page.getByTestId('location-lng').fill('73.8567');
  await page.getByTestId('visit-due').fill('2030-01-15');
  await page.getByTestId('visit-instructions').fill('Meet the secretary after 6 PM');
  await page.getByTestId('visit-save').click();
  await expectToast(page, `Visit assigned to Field Asha ${RUN}`);
  const row = page.getByTestId('visits-table').locator('tr').filter({ hasText: society });
  await expect(row.getByText('To visit')).toBeVisible();

  // The partner marks it visited in the app (same API the app calls).
  const mine = await apiCall('GET', '/platform/my-visits?status=assigned', { token: PT });
  const v = mine.items.find((x) => x.societyName === society);
  await apiCall('POST', `/platform/my-visits/${v._id}/visit`, { token: PT, body: { location: { lat: 18.5231, lng: 73.8567, label: 'Shivaji Nagar' }, accuracyM: 12, outcome: 'not_interested', note: 'He don’t have interest' } });

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(row.getByText('Not interested')).toBeVisible();
  await expect(row.getByText('“He don’t have interest”')).toBeVisible();
  await expect(row.getByText(/3\d\d m from the planned spot/)).toBeVisible();
  await row.getByTestId('visit-open').click();
  const drawer = page.getByTestId('visit-drawer');
  await expect(drawer.getByText('Visit report')).toBeVisible();
  await expect(drawer.getByTestId('visit-planned-coords')).toHaveText('18.520400, 73.856700');
  await expect(drawer.getByTestId('visit-actual-coords')).toHaveText('18.523100, 73.856700');
  await expect(drawer.getByText('± 12 m')).toBeVisible();
  await page.keyboard.press('Escape');

  // Second visit → cancel with a reason.
  await apiCall('POST', '/platform/visits', { token: T, body: { partnerId: partner._id, societyName: `Lake View ${RUN}` } });
  await page.getByRole('button', { name: 'Refresh' }).click();
  const row2 = page.getByTestId('visits-table').locator('tr').filter({ hasText: `Lake View ${RUN}` });
  await row2.getByTestId('visit-cancel').click();
  await page.getByRole('dialog').locator('textarea').fill('Society merged');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel visit' }).click();
  await expectToast(page, 'Visit cancelled');
  await expect(row2.getByText('Society merged')).toBeVisible();

  await page.getByTestId('visit-filter-partner').selectOption(partner._id);
  await expect(page.getByText('2 visits', { exact: true })).toBeVisible();
  await expect(page.getByTestId('visits-table').locator('tbody tr')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/partner-visits-1440.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/partner-visits-390.png', fullPage: true });
  await apiCall('POST', `/platform/subadmins/${partner._id}/status`, { token: T, body: { status: 'disabled' } });
});
