import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import { apiCall, expectToast, ownerLogin, ownerToken, RUN } from './helpers.js';

/**
 * Master Admin → App banners (skills/app-banners), against the LOCAL backend: Custom shape with width : height (bad
 * ratio blocks Save in place) → saved → the app gets the new ratio · a video banner uploads, previews as a muted
 * looping <video> and is listed with a "Video" tag. Restores the member display to Standard afterwards.
 */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(2048, 1)]);

test('owner sets a custom banner size and adds a video banner', async ({ page }) => {
  const T = await ownerToken();
  await ownerLogin(page);
  await page.goto('/admin/banners');
  await expect(page.getByTestId('banners-page')).toBeVisible();

  // Custom size
  await page.getByTestId('banner-shape-custom').click();
  await expect(page.getByTestId('banner-custom')).toBeVisible();
  await page.getByTestId('banner-custom-width').fill('1');
  await page.getByTestId('banner-custom-height').fill('3');
  await expect(page.getByTestId('banner-display').getByRole('alert')).toContainText('between 1');
  await page.getByTestId('banner-custom-width').fill('7');
  await page.getByTestId('banner-custom-height').fill('2');
  await expect(page.getByTestId('banner-display').getByRole('alert')).toHaveCount(0);
  await page.getByTestId('banner-display-save').click();
  await expectToast(page, 'Banner size saved');
  const saved = await apiCall('GET', '/platform/banners', { token: T });
  expect(saved.display.member).toMatchObject({ shape: 'custom', width: 7, height: 2, aspectRatio: 3.5 });

  // Video banner
  await page.getByTestId('banner-add').click();
  await expect(page.getByTestId('banner-form')).toBeVisible();
  await page.getByTestId('banner-file').setInputFiles({ name: `promo-${RUN}.mp4`, mimeType: 'video/mp4', buffer: MP4 });
  const preview = page.getByTestId('banner-form').getByTestId('banner-video');
  await expect(preview).toHaveCount(1);
  expect(await preview.evaluate((v) => v.muted && v.loop && v.autoplay)).toBe(true);
  await page.getByLabel('Title (optional)').fill(`Video ${RUN}`);
  await page.getByTestId('banner-save').click();
  await expectToast(page, 'Banner added');
  const card = page.getByTestId('banner-list').locator('> *').filter({ hasText: `Video ${RUN}` });
  await expect(card.getByTestId('banner-video')).toHaveCount(1);
  await expect(card.getByText('Video', { exact: true })).toBeVisible();

  // Clean up
  const list = await apiCall('GET', '/platform/banners', { token: T });
  for (const b of list.member.filter((x) => x.title === `Video ${RUN}`)) await apiCall('DELETE', `/platform/banners/${b._id}`, { token: T });
  await apiCall('PUT', '/platform/banners/display/member', { token: T, body: { shape: 'standard', fullWidth: false } });
});
