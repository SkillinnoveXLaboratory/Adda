---
name: app-banners
description: Use when touching the banner images / videos on the member home and vendor dashboard in the app, or the Master Admin "Banners" page that manages them (upload, audience, order, on/off). Backend /banners, /platform/banners*; Adda_App BannerCarousel; Admin_Panel Banners page.
---

# App banners (member home + vendor dashboard)

Contract: `docs/backend/API.md` → "Banners". Related: `skills/platform-subadmins` (area `banners`).

## Rules
1. Master Admin → **Banners** (permission area `banners`: view / manage). Two lists: **Members** (home screen) and
   **Vendors** (vendor dashboard). Each banner = one uploaded image (JPG/PNG/WebP ≤ 5 MB) **or video** (MP4/WebM
   ≤ 30 MB, file signature checked; video uploads are allowed only for banners) + optional title (alt text, never
   drawn on the banner), on/off, order. At most 10 per audience. The Admin page previews videos muted on a loop.
2. The app shows only `active` banners of its audience, in `sort` order, as a swipeable carousel (auto-advances every
   5 s, dots, no text or button on top). No banners → the plain building photo, also without text.
3. `GET /banners?audience=member|vendor` needs an app session; members only get member banners, vendors vendor
   banners (the server picks from the account type; the query can't widen it). Images are public media URLs.
   **Videos only with `?media=video`** — older app builds (no player) never receive them. `/media/:id` supports HTTP
   Range (iPhone players need 206 responses).
4. Every change is audited (`platform.banner_*`). Delete removes the banner; the image stays as media.
5. **Banner size** per audience (Master Admin → Banners → "Banner size" card, `banners.manage`): shape `wide` 3:1,
   `standard` 2.5:1 (default), `tall` 2:1 or `photo` 16:9, and **Full screen width** (edge to edge, no rounded
   corners). Stored as PlatformSetting `banners.display.<audience>` (not on the Settings page), returned with
   `GET /banners` as `display`; the app frame uses that aspect ratio. The card shows a phone preview and the best
   upload size (1200 px wide at that ratio). Audited `platform.banner_display`. **Custom**: any whole-number
   width : height (1–100 each) between 1:1 and 5:1, validated in place in the Admin card and again on the server.
6. **Video in the app** (`BannerCarousel`, expo-video — a native module, so it needs a new APK/AAB): plays inside the
   same banner frame, with sound (speaker button on the banner mutes it for the session; web starts muted because browsers block sound autoplay), no controls, `cover` fit; only the slide on screen plays, and nothing plays while the
   screen is not focused. Images stay 5 s; a video moves to the next banner when it ends (60 s safety net); a single
   video loops. The frame measures itself even while showing the fallback photo (it is reused when banners arrive).

## Checks
`node scripts/otp-delivery-check.mjs` (banner section) — owner creates / reorders / disables / deletes; sub-admin
with `banners.view` can't write (403); member sees only active member banners, vendor only vendor ones; bad image
id 400; 11th banner 409; MP4 + WebM upload, video refused for KYC, image > 5 MB 400, `?media=video` opt-in, Range
206 / suffix / 416. `npm run subadmin-check` (area matrix includes banners; custom size valid + 5 invalid cases).
`npx playwright test tests/e2e/banners.spec.js` (Admin_Panel: custom size + video upload). UI: Banners page at 390 / 1440 px;
app home + vendor dashboard carousel at 360 / 412 px, fallback photo when empty.
