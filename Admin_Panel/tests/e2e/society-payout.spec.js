import { expect, test } from '@playwright/test';
import { apiCall, expectToast, ownerLogin, ownerToken, RUN, withVerhoeff } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const file = (name) => ({ name, mimeType: 'image/png', buffer: PNG });

/**
 * Master Admin → society → "Society payout account (Cashfree)" (skills/society-payouts), against the LOCAL backend:
 * empty form shows errors in place → owner enters the society's PAN, signatory Aadhaar, bank, contact and the three
 * documents → the card shows masked values, "KYC saved" and 0% commission → editing keeps the saved secrets.
 */
test('owner enters a society’s payout KYC', async ({ page }) => {
  const T = await ownerToken();
  const reg = await apiCall('POST', '/public/society-registrations', { body: { societyName: `Payout Park ${RUN}`, addressLine: '1 Main Road', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', phone: '9822012345', email: `payout.${RUN.toLowerCase()}@example.com`, representative: { name: 'Meera Rao', designation: 'Secretary', phone: '9822012346', email: `payout.sec.${RUN.toLowerCase()}@example.com` } } });
  const regs = await apiCall('GET', '/platform/society-registrations', { token: T });
  const regId = regs.items.find((r) => r.referenceCode === reg.referenceCode)._id;
  const appr = await apiCall('POST', `/platform/society-registrations/${regId}/approve`, { token: T, body: {} });
  const sid = appr.society._id;

  await ownerLogin(page);
  await page.goto(`/admin/societies/${sid}`);
  const card = page.getByTestId('society-payout');
  await expect(card.getByText('KYC not added')).toBeVisible();
  await expect(card.getByText('0% commission')).toBeVisible();
  await page.getByTestId('society-kyc-open').click();
  await page.getByTestId('sk-save').click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Enter the society’s PAN')).toBeVisible();
  await expect(modal.getByText('Upload the pan card')).toBeVisible();

  const pan = `AACTP${String(Date.now()).slice(-4)}R`;
  await page.getByTestId('sk-pan').fill(pan);
  await page.getByTestId('sk-aadhaar').fill(withVerhoeff(`6${String(Date.now()).slice(-10)}`));
  await page.getByTestId('sk-bankAccountHolder').fill(`Payout Park ${RUN} CHS`);
  await page.getByTestId('sk-bankIfsc').fill('hdfc0001234');
  await page.getByTestId('sk-bankAccountNumber').fill('500200123456');
  await page.getByTestId('sk-bankAccountConfirm').fill('500200123456');
  await page.getByTestId('sk-contactName').fill('Meera Rao');
  await page.getByTestId('sk-contactPhone').fill('9822012346');
  await page.getByTestId('sk-contactEmail').fill('treasurer@example.com');
  for (const k of ['panPhoto', 'aadhaarFront', 'aadhaarBack']) {
    await page.getByTestId(`sk-${k}`).locator('input[type=file]').setInputFiles(file(`${k}.png`));
    await expect(page.getByTestId(`sk-${k}`).getByText(`${k}.png`)).toBeVisible();
  }
  await page.screenshot({ path: 'test-results/society-payout-form.png', fullPage: false });
  await page.getByTestId('sk-save').click();
  await expectToast(page, 'Society payout KYC saved');
  await expect(card.getByText('KYC submitted')).toBeVisible();
  await expect(card.getByText(`••••••${pan.slice(-4)}`)).toBeVisible();
  await expect(card.getByText('••••••3456 · HDFC0001234')).toBeVisible();
  await expect(card.getByText(pan)).toHaveCount(0);
  await expect(page.getByTestId('society-payout-sync')).toBeVisible();

  // Edit without re-typing secrets: kept.
  await page.getByTestId('society-kyc-open').click();
  await expect(modal.getByText(`Saved ••••••${pan.slice(-4)} — leave empty to keep`)).toBeVisible();
  await page.getByTestId('sk-bankName').fill('HDFC Bank');
  await page.getByTestId('sk-save').click();
  await expectToast(page, 'Society payout KYC saved');
  const k = await apiCall('GET', `/platform/societies/${sid}/payout-kyc`, { token: T });
  expect(k.kyc.bankName).toBe('HDFC Bank');
  expect(k.kyc.pan).toBe(`••••••${pan.slice(-4)}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/society-payout-390.png', fullPage: false });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});
