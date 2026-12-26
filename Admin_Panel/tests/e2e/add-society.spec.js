import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import { apiCall, expectToast, ownerLogin, ownerToken, randPhone, RUN } from './helpers.js';

/**
 * Master Admin → Add society (permission area `onboarding`, skills/platform-subadmins), against the LOCAL backend:
 * empty form shows in-place errors · Plot hides buildings / floors · owner fills every property fact + map location +
 * layout plan, "Same as chief promoter" → "Sent for approval" → listed under "Added by me" → the Applications drawer
 * shows the Property section, the layout plan and "Added by" → the society created on approval keeps the facts.
 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const NAME = `Admin Added Heights ${RUN}`;

test('owner adds a society with property details; it waits for approval', async ({ page }) => {
  await ownerLogin(page);
  await page.goto('/admin/add-society');
  await page.getByTestId('add-society-open').click();
  await expect(page.getByTestId('add-society-form')).toBeVisible();

  await page.getByTestId('add-society-submit').click();
  await expect(page.locator('[role="alert"]').first()).toBeVisible(); // in-place errors, nothing sent

  await page.getByTestId('add-society-name').fill(NAME);
  await page.getByTestId('add-society-phone').fill(randPhone());
  await page.getByTestId('add-society-email').fill(`office.${RUN.toLowerCase()}@society.local`);
  await page.getByTestId('add-society-type-plot').click();
  await expect(page.getByTestId('add-society-buildings')).toHaveCount(0);
  await page.getByTestId('add-society-type-building').click();
  await page.getByTestId('add-society-registration-registered').click();
  await page.getByTestId('add-society-units').fill('64');
  await page.getByTestId('add-society-buildings').fill('2');
  await page.getByTestId('add-society-floors').fill('16');
  await page.getByTestId('add-society-promoter-name').fill('Kiran Shah');
  await page.getByTestId('add-society-promoter-phone').fill(randPhone());
  await page.getByTestId('add-society-builder-name').fill('Skyline Builders');
  await page.getByTestId('add-society-address').fill('7 Park Street, Ballygunge');
  await page.getByTestId('add-society-city').fill('Kolkata');
  await page.getByTestId('add-society-state').selectOption('West Bengal');
  await page.getByTestId('add-society-pincode').fill('700019');
  await page.getByTestId('location-lat').fill('22.5726');
  await page.getByTestId('location-lng').fill('88.3639');
  await page.getByTestId('add-society-same-as-promoter').check();
  await page.getByTestId('add-society-rep-email').fill(`sec.${RUN.toLowerCase()}@society.local`);
  await page.getByTestId('add-society-layout-plan-input').setInputFiles({ name: 'layout-plan.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('add-society-layout-plan')).toContainText('layout-plan.png');
  // Society photos: at least one required (submit shows the error), up to four.
  await page.getByTestId('add-society-submit').click();
  await expect(page.getByTestId('add-society-photos-error')).toHaveText('Add at least one photo of the society');
  for (const n of [1, 2]) {
    await page.getByTestId('add-society-photo-new-input').setInputFiles({ name: `gate-${n}.png`, mimeType: 'image/png', buffer: PNG });
    await expect(page.getByTestId(`add-society-photo-${n - 1}`)).toContainText(`gate-${n}.png`);
  }
  await expect(page.getByTestId('add-society-photos-error')).toHaveCount(0);
  await page.getByTestId('add-society-submit').click();
  await expectToast(page, 'Sent for approval');
  await expect(page.getByTestId('add-society-table')).toContainText(NAME);

  // Reviewers see the facts, the layout plan and who added it.
  const token = await ownerToken();
  const list = await apiCall('GET', `/platform/society-registrations?q=${encodeURIComponent(NAME)}`, { token });
  const reg = list.items.find((r) => r.societyName === NAME);
  expect(reg?.propertyDetails).toMatchObject({ propertyType: 'building', registrationStatus: 'registered', totalBuildings: 2, totalFloors: 16, chiefPromoter: { name: 'Kiran Shah' }, builder: { name: 'Skyline Builders' } });
  expect(reg?.representative?.name).toBe('Kiran Shah');
  await page.goto(`/admin/applications?open=${reg._id}`);
  await expect(page.getByTestId('application-property')).toContainText('Skyline Builders');
  await expect(page.getByTestId('application-layout-plan')).toBeVisible();
  await expect(page.getByTestId('application-photos').locator('img')).toHaveCount(2);
  await expect(page.getByTestId('application-added-by')).toBeVisible();

  const approved = await apiCall('POST', `/platform/society-registrations/${reg._id}/approve`, { token, body: {} });
  await page.goto(`/admin/societies/${approved.society._id}`);
  await expect(page.getByTestId('society-property')).toContainText('Kiran Shah');
  await expect(page.getByTestId('society-layout-plan')).toBeVisible();
  await expect(page.getByTestId('society-photos').locator('img')).toHaveCount(2);
});
