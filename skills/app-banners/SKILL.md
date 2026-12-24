---
name: app-banners
description: Use when touching the banner images on the member home and vendor dashboard in the app, or the Master Admin "Banners" page that manages them (upload, audience, order, on/off). Backend /banners, /platform/banners*; Adda_App BannerCarousel; Admin_Panel Banners page.
---

# App banners (member home + vendor dashboard)

Contract: `docs/backend/API.md` → "Banners". Related: `skills/platform-subadmins` (area `banners`).

## Rules
1. Master Admin → **Banners** (permission area `banners`: view / manage). Two lists: **Members** (home screen) and
   **Vendors** (vendor dashboard). Each banner = one uploaded image (JPG/PNG/WebP ≤ 5 MB, recommended 1000 × 400,
   5:2) + optional title (alt text, never drawn on the image), on/off, order. At most 10 per audience.
2. The app shows only `active` banners of its audience, in `sort` order, as a swipeable carousel (auto-advances every
   5 s, dots, no text or button on top). No banners → the plain building photo, also without text.
3. `GET /banners?audience=member|vendor` needs an app session; members only get member banners, vendors vendor
   banners (the server picks from the account type; the query can't widen it). Images are public media URLs.
4. Every change is audited (`platform.banner_*`). Delete removes the banner; the image stays as media.
5. **Banner size** per audience (Master Admin → Banners → "Banner size" card, `banners.manage`): shape `wide` 3:1,
   `standard` 2.5:1 (default), `tall` 2:1 or `photo` 16:9, and **Full screen width** (edge to edge, no rounded
   corners). Stored as PlatformSetting `banners.display.<audience>` (not on the Settings page), returned with
   `GET /banners` as `display`; the app frame uses that aspect ratio. The card shows a phone preview and the best
   upload size (1200 px wide at that ratio). Audited `platform.banner_display`.

## Checks
`node scripts/otp-delivery-check.mjs` (banner section) — owner creates / reorders / disables / deletes; sub-admin
with `banners.view` can't write (403); member sees only active member banners, vendor only vendor ones; bad image
id 400; 11th banner 409. `npm run subadmin-check` (area matrix includes banners). UI: Banners page at 390 / 1440 px;
app home + vendor dashboard carousel at 360 / 412 px, fallback photo when empty.
