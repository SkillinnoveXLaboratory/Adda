#!/usr/bin/env node
/**
 * Dry checker for Master Admin sub-admins (see skills/platform-subadmins/SKILL.md).
 *
 *  1. Static: every platformRouter route in Backend/server.js carries a permission guard.
 *  2. Owner creates / edits / disables sub-admins; validation and owner-only rules.
 *  3. Permission matrix: for every area, a sub-admin with only `area.view` can read that area and nothing else,
 *     can't use its write route; with `area.manage` the write route passes the guard.
 *  6. Add society (onboarding): property details + layout plan, sent for approval; a Partner can't approve their own.
 *  7. Partner visits: assign (visits.manage), partner marks visited with GPS + outcome + note, logs own visits, owner sees all.
 *  5. Partner app sign-in (POST /auth/partner/login) and banner size (PUT /platform/banners/display/:audience).
 *  4. Badges filtered, society workspace read vs write, changes apply without re-login, disable revokes the
 *     session, password reset, sub-admins protected from the Accounts page, audit trail.
 *
 * LOCAL backend only:  API_BASE=http://127.0.0.1:3013 npm run subadmin-check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { superAdminLogin } from './sa-login.mjs';

const BASE = (process.env.API_BASE || 'http://127.0.0.1:3013').replace(/\/$/, '');
if (/adda\.skillinnovex\.in|mongodb\.net|vercel\.app/.test(BASE)) {
  console.error('Refusing to run against production. Use a local backend.');
  process.exit(2);
}
const API = `${BASE}/api/v1`;
const SA = { email: process.env.SA_EMAIL || 'admin@addaapp.local', password: process.env.SA_PASSWORD || 'DevAdmin12345' };
const RUN = Date.now().toString(36);
const PASSWORD = 'Helper2026secure';
const FAKE = '0123456789abcdef01234567'; // valid ObjectId that matches nothing

const results = [];
const ok = (name, cond, detail) => {
  results.push({ name, pass: Boolean(cond) });
  console.log(`  ${cond ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✘\x1b[0m'} ${name}${!cond && detail !== undefined ? `  → ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)}` : ''}`);
  return Boolean(cond);
};
const head = (s) => console.log(`\n\x1b[1m${s}\x1b[0m`);

// Stay under the backend's 300 requests/min per IP.
let last = 0;
async function call(method, p, { token, body, reason } = {}) {
  const wait = last + 230 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (reason) headers['X-Action-Reason'] = encodeURIComponent(reason);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (res.status === 429) {
    console.error('\nRate limited. Start the local API with LOGIN_RATE_LIMIT=2000 and wait a minute between suites.');
    process.exit(1);
  }
  return { status: res.status, json };
}
const login = (email, password) => call('POST', '/auth/admin/login', { body: { email, password } });
const code = (r) => r.json?.error?.code || r.json?.code;
const denied = (r) => r.status === 403 && code(r) === 'PERMISSION_DENIED';
const passesGuard = (r) => r.status !== 403 && r.status !== 401 && r.status < 500;

// ---------------------------------------------------------------- 1. static route scan
head('1. Every platform route has a permission guard (Backend/server.js)');
const serverFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Backend/server.js');
const src = fs.readFileSync(serverFile, 'utf8');
const routeLines = src.split('\n').filter((l) => /^platformRouter\.(get|post|put|patch|delete)\(/.test(l));
const unguarded = routeLines.filter((l) => !/requirePlatformPerm\(|requireOwner|requireSubAdmin|requirePartner/.test(l) && !l.startsWith("platformRouter.get('/overview', "));
ok(`${routeLines.length} platform routes found`, routeLines.length >= 50, routeLines.length);
ok('no platform route without requirePlatformPerm / requireOwner / requireSubAdmin / requirePartner', unguarded.length === 0, unguarded.join('\n'));
const ownerOnly = routeLines.filter((l) => /'\/(subadmin-payouts[^']*|vendors\/:id\/(pricing|payout|payout-details|subadmin-share))'/.test(l));
ok('rates, Cashfree payout, sub-admin share and payouts are owner-only routes', ownerOnly.length === 6 && ownerOnly.every((l) => l.includes('requireOwner')), ownerOnly);
const wallet = routeLines.filter((l) => l.includes("'/my-earnings"));
ok('sub-admin wallet routes are sub-admin only', wallet.length === 2 && wallet.every((l) => l.includes('requireSubAdmin')), wallet);
const myVisits = routeLines.filter((l) => l.includes("'/my-visits"));
ok('My visits routes are partner only (requirePartner)', myVisits.length === 4 && myVisits.every((l) => l.includes('requirePartner')), myVisits);
ok('workspace (/societies/:sid/manage) checks permission in loadPlatformSociety', /async function loadPlatformSociety[\s\S]{0,400}platformAllows\(req\.user, write \? 'societies\.manage' : 'societies\.view'\)/.test(src));
ok('sub-admin management routes are owner-only', routeLines.filter((l) => l.includes("'/subadmins")).every((l) => l.includes('requireOwner')) && routeLines.some((l) => l.includes("'/subadmins")));

// Route used per area: [read, write]. Write routes use a non-existent id or an empty body, so passing the guard
// gives 400/404 and changes nothing.
const AREAS = {
  dashboard: { read: ['GET', '/platform/overview/insights'] },
  applications: { read: ['GET', '/platform/society-registrations'], write: ['POST', `/platform/society-registrations/${FAKE}/review`] },
  societies: { read: ['GET', '/platform/societies'], write: ['POST', `/platform/societies/${FAKE}/suspend`, { reason: 'dry check' }] },
  members: { read: ['GET', '/platform/members'], write: ['POST', `/platform/users/${FAKE}/sign-out-all`, { reason: 'dry check' }] },
  accounts: { read: ['GET', '/platform/users'], write: ['POST', `/platform/users/${FAKE}/disabled`, { reason: 'dry check' }] },
  vendors: { read: ['GET', '/platform/vendors'], write: ['POST', `/platform/vendors/${FAKE}/kyc`, {}] },
  service_bookings: { read: ['GET', '/platform/service-bookings'] },
  orders: { read: ['GET', '/platform/product-orders'] },
  earnings: { read: ['GET', '/platform/earnings'] },
  listings: { read: ['GET', '/platform/listings'], write: ['POST', `/platform/listings/property/${FAKE}/moderate`, {}] },
  ads: { read: ['GET', '/platform/ads'], write: ['POST', `/platform/ads/${FAKE}/review`, {}] },
  reports: { read: ['GET', '/platform/content-reports'] },
  payments: { read: ['GET', '/platform/payments'] },
  audit: { read: ['GET', '/platform/audit-logs'] },
  categories: { read: ['GET', '/platform/categories'], write: ['POST', '/platform/categories', {}] },
  announcements: { read: ['GET', '/platform/announcements'], write: ['POST', `/platform/announcements/${FAKE}/archive`] },
  settings: { read: ['GET', '/platform/settings'], write: ['PUT', '/platform/settings/support.email', {}] },
  banners: { read: ['GET', '/platform/banners'], write: ['POST', '/platform/banners', {}] },
  onboarding: { read: ['GET', '/platform/my-society-registrations'], write: ['POST', '/platform/society-registrations', {}] },
  visits: { read: ['GET', '/platform/visits'], write: ['POST', '/platform/visits', {}] },
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
async function upload(token, p, pdf = false) {
  const form = new FormData();
  form.append('file', pdf ? new Blob([PDF], { type: 'application/pdf' }) : new Blob([PNG], { type: 'image/png' }), pdf ? 'doc.pdf' : 'layout.png');
  const res = await fetch(`${API}${p}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const hit = (token, [method, p, body]) => call(method, p, { token, body });

async function main() {
  // ---------------------------------------------------------------- 2. owner manages sub-admins
  head('2. Owner creates and manages sub-admins');
  const owner = await superAdminLogin(API, SA.email, SA.password);
  if (!ok('owner signs in', owner.status === 200, owner.status)) return;
  const OT = owner.body.accessToken;
  const ownerId = owner.body.user._id;

  const list0 = await call('GET', '/platform/subadmins', { token: OT });
  ok('GET /platform/subadmins → 200 with permission catalogue', list0.status === 200 && Array.isArray(list0.json?.catalogue) && list0.json.catalogue.length === Object.keys(AREAS).length, list0.json?.catalogue?.length);
  const cat = list0.json?.catalogue || [];
  ok('catalogue areas match the checker (no area left untested)', cat.every((c) => AREAS[c.area]) && Object.keys(AREAS).every((a) => cat.some((c) => c.area === a)), cat.map((c) => c.area));
  ok('view-only areas have no write route here', cat.filter((c) => c.viewOnly).every((c) => !AREAS[c.area].write));

  const email = `helper.${RUN}@nivasa.local`;
  const base = { name: 'Dry Check Helper', email, password: PASSWORD };
  let r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, password: 'short1', permissions: ['vendors.view'] } });
  ok('weak password → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, password: 'onlyletterslong', permissions: ['vendors.view'] } });
  ok('password without numbers → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, permissions: [] } });
  ok('no permission ticked → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, permissions: ['made.up', 'subadmins.manage'] } });
  ok('only unknown permissions (incl. "subadmins.manage") → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, email: SA.email, permissions: ['vendors.view'] } });
  ok('email already used (owner) → 409 EMAIL_TAKEN', r.status === 409 && code(r) === 'EMAIL_TAKEN', r);
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, email: 'not-an-email', permissions: ['vendors.view'] } });
  ok('invalid email → 400', r.status === 400, r.status);

  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, permissions: ['ads.manage', 'made.up', 'vendors.view'] } });
  if (!ok('create sub-admin → 201', r.status === 201, r)) return;
  const sub = r.json;
  ok('manage adds view; unknown dropped', JSON.stringify(sub.permissions) === JSON.stringify(['vendors.view', 'ads.view', 'ads.manage']), sub.permissions);
  ok('response has no password hash', !JSON.stringify(sub).includes('passwordHash'));
  r = await call('POST', '/platform/subadmins', { token: OT, body: { ...base, permissions: ['vendors.view'] } });
  ok('same email twice → 409', r.status === 409, r.status);

  // ---------------------------------------------------------------- sign-in
  head('Sub-admin sign-in');
  r = await login(email, PASSWORD);
  if (!ok('sub-admin signs in at Master Admin login → 200', r.status === 200, r)) return;
  let ST = r.json.accessToken;
  ok('login says platformRole sub_admin + permissions', r.json.user.platformRole === 'sub_admin' && r.json.user.platformPermissions?.includes('ads.manage'), r.json.user);
  const me = await call('GET', '/me', { token: ST });
  ok('/me returns the same permissions', JSON.stringify(me.json?.user?.platformPermissions) === JSON.stringify(sub.permissions), me.json?.user);
  ok('owner /me has no permission list (has everything)', !owner.body.user.platformPermissions);

  head('Owner-only rules');
  ok('sub-admin GET /platform/subadmins → 403 OWNER_ONLY', code(await call('GET', '/platform/subadmins', { token: ST })) === 'OWNER_ONLY');
  ok('sub-admin can’t create sub-admins → 403', (await call('POST', '/platform/subadmins', { token: ST, body: { ...base, email: `x.${RUN}@nivasa.local`, permissions: ['audit.view'] } })).status === 403);
  ok('sub-admin can’t raise own permissions → 403', (await call('PATCH', `/platform/subadmins/${sub._id}`, { token: ST, body: { permissions: ['settings.manage'] } })).status === 403);
  ok('owner account is not a sub-admin (PATCH → 404)', (await call('PATCH', `/platform/subadmins/${ownerId}`, { token: OT, body: { name: 'Hacked' } })).status === 404);
  ok('Accounts page can’t disable a sub-admin → 403', (await call('POST', `/platform/users/${sub._id}/disabled`, { token: OT, body: { reason: 'dry check' } })).status === 403);
  ok('Members page can’t set a sub-admin password → 403', (await call('POST', `/platform/users/${sub._id}/password`, { token: OT, body: { password: 'Another2026pass', reason: 'dry check' } })).status === 403);
  const accts = await call('GET', '/platform/users?role=sub_admin', { token: OT });
  ok('Accounts filter role=sub_admin lists the sub-admin', accts.json?.items?.some((u) => u._id === sub._id), accts.json?.items?.length);

  // ---------------------------------------------------------------- 3. matrix
  head('3. Permission matrix (view-only / manage per area)');
  for (const [area, routes] of Object.entries(AREAS)) {
    const p = await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: [`${area}.view`] } });
    if (!ok(`${area}: set to view only`, p.status === 200, p)) continue;
    const own = await hit(ST, routes.read);
    ok(`${area}.view → can read (${routes.read[1].replace(FAKE, ':id')})`, own.status === 200, own);
    if (routes.write) {
      const w = await hit(ST, routes.write);
      ok(`${area}.view → write denied (${routes.write[0]} ${routes.write[1].replace(FAKE, ':id')})`, denied(w), w);
    }
    const others = Object.entries(AREAS).filter(([a]) => a !== area);
    const leaks = [];
    for (const [a, rt] of others) if (!denied(await hit(ST, rt.read))) leaks.push(a);
    ok(`${area}.view → every other area denied`, leaks.length === 0, leaks);
    if (routes.write) {
      await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: [`${area}.manage`] } });
      const w = await hit(ST, routes.write);
      ok(`${area}.manage → write passes the guard (${w.status})`, passesGuard(w), w);
    }
  }

  head('Vendor pricing and Cashfree are owner-only (sub-admins add vendors only)');
  const ownerOnlyCode = (r) => r.status === 403 && code(r) === 'OWNER_ONLY';
  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: ['vendors.manage'] } });
  const pm = await call('PATCH', `/platform/vendors/${FAKE}/pricing`, { token: ST, body: { commissionPercent: 10 } });
  ok('vendors.manage → pricing 403 OWNER_ONLY', ownerOnlyCode(pm), pm);
  ok('vendors.manage → Cashfree create/refresh 403 OWNER_ONLY', ownerOnlyCode(await call('POST', `/platform/vendors/${FAKE}/payout`, { token: ST })));
  ok('vendors.manage → Cashfree details 403 OWNER_ONLY', ownerOnlyCode(await call('PATCH', `/platform/vendors/${FAKE}/payout-details`, { token: ST, body: { gstin: '' } })));
  ok('vendors.manage → KYC approve 403 OWNER_ONLY', ownerOnlyCode(await call('POST', `/platform/vendors/${FAKE}/kyc`, { token: ST, body: { decision: 'approved' } })));
  ok('vendors.manage → sub-admin share 403 OWNER_ONLY', ownerOnlyCode(await call('PATCH', `/platform/vendors/${FAKE}/subadmin-share`, { token: ST, body: { sharePercent: 10 } })));
  ok('vendors.manage → add vendor with rates 403 OWNER_ONLY', ownerOnlyCode(await call('POST', '/platform/vendors', { token: ST, body: { name: 'Rate Try', phone: '9876500000', email: `rate-${RUN}@check.local`, password: 'VendorCheck12345', commissionPercent: 10 } })));
  ok('owner → pricing passes the guard (404 unknown vendor)', (await call('PATCH', `/platform/vendors/${FAKE}/pricing`, { token: OT, body: { commissionPercent: 10 } })).status === 404);
  ok('owner can’t open a wallet (/my-earnings → 403 SUB_ADMIN_ONLY)', code(await call('GET', '/platform/my-earnings', { token: OT })) === 'SUB_ADMIN_ONLY');
  ok('sub-admin can’t list payouts (owner only)', ownerOnlyCode(await call('GET', '/platform/subadmin-payouts', { token: ST })));
  ok('coupons are gone: /platform/coupons → 404', (await call('GET', '/platform/coupons', { token: OT })).status === 404);

  head('Badge counts and society workspace');
  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: ['vendors.view'] } });
  const ov = await call('GET', '/platform/overview', { token: ST });
  ok('overview: sub-admin gets only counts they can view', ov.status === 200 && 'pendingKyc' in (ov.json?.counts || {}) && !('pendingRegistrations' in ov.json.counts) && !('users' in ov.json.counts) && !ov.json.billing, ov.json);
  const ovOwner = await call('GET', '/platform/overview', { token: OT });
  ok('overview: owner still gets every count', 'pendingRegistrations' in (ovOwner.json?.counts || {}) && ovOwner.json?.billing);
  ok('workspace read without societies.view → 403', denied(await call('GET', `/platform/societies/${FAKE}/manage/overview`, { token: ST })));
  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: ['societies.view'] } });
  ok('workspace read with societies.view → passes guard (404 unknown society)', (await call('GET', `/platform/societies/${FAKE}/manage/overview`, { token: ST })).status === 404);
  ok('workspace write with societies.view → 403', denied(await call('POST', `/platform/societies/${FAKE}/manage/announcements`, { token: ST, body: {}, reason: 'dry check' })));
  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: ['societies.manage'] } });
  ok('workspace write with societies.manage → passes guard (404 unknown society)', (await call('POST', `/platform/societies/${FAKE}/manage/announcements`, { token: ST, body: {}, reason: 'dry check' })).status === 404);

  // ---------------------------------------------------------------- 4. lifecycle
  head('4. Changes apply at once, audit, password, disable');
  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: ['vendors.manage'] } });
  ok('permission change applies without re-login', (await call('GET', '/platform/vendors', { token: ST })).status === 200 && denied(await call('GET', '/platform/societies', { token: ST })));
  ok('/me reflects the change', JSON.stringify((await call('GET', '/me', { token: ST })).json?.user?.platformPermissions) === JSON.stringify(['vendors.view', 'vendors.manage']));
  ok('PATCH with empty permissions → 400', (await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { permissions: [] } })).status === 400);
  ok('PATCH with nothing → 400', (await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: {} })).status === 400);
  // The sub-admin adds a vendor (no rates) so the action is written and audited with actorRole sub_admin.
  const vphone = `9${String(Date.now()).slice(-9)}`;
  const cc = await call('POST', '/platform/vendors', { token: ST, body: { name: `Sub check vendor ${RUN}`, phone: vphone, email: `subv-${RUN}@check.local`, password: 'VendorCheck12345' } });
  ok('sub-admin with vendors.manage adds a vendor (no rates) → 201, rates 0', cc.status === 201 && cc.json?.pricing?.commissionPercent === 0, cc);

  await call('PATCH', `/platform/subadmins/${sub._id}`, { token: OT, body: { name: 'Dry Check Helper 2' } }); // name only keeps permissions
  const logs = await call('GET', '/platform/audit-logs?action=platform.subadmin&limit=50', { token: OT });
  const acts = new Set((logs.json?.items || []).filter((l) => String(l.targetId) === sub._id).map((l) => l.action));
  ok('audit: subadmin_created and subadmin_updated written', acts.has('platform.subadmin_created') && acts.has('platform.subadmin_updated'), [...acts]);
  const couponLog = await call('GET', '/platform/audit-logs?action=platform.vendor_created&limit=20', { token: OT });
  const byHelper = (couponLog.json?.items || []).find((l) => String(l.actor?._id || l.actor) === sub._id);
  ok('audit: action by sub-admin recorded with actorRole sub_admin', byHelper?.actorRole === 'sub_admin', byHelper || couponLog.json?.items?.slice(0, 2));
  ok('sub-admin can’t read audit log without audit.view', denied(await call('GET', '/platform/audit-logs', { token: ST })));

  const selfPw = await call('POST', '/me/password', { token: ST, body: { currentPassword: PASSWORD, newPassword: 'Changed2026secure' } });
  ok('sub-admin changes own password (My security) → 200', selfPw.status === 200, selfPw);
  ok('new password signs in', (await login(email, 'Changed2026secure')).status === 200);

  const reset = await call('POST', `/platform/subadmins/${sub._id}/password`, { token: OT, body: { password: 'Reset2026secure' } });
  ok('owner sets a new password → 200', reset.status === 200, reset);
  ok('old session ended after reset → 401', (await call('GET', '/me', { token: ST })).status === 401);
  ok('weak reset password → 400', (await call('POST', `/platform/subadmins/${sub._id}/password`, { token: OT, body: { password: 'weakweakweak' } })).status === 400);
  r = await login(email, 'Reset2026secure');
  ok('reset password signs in', r.status === 200, r.status);
  ST = r.json?.accessToken;

  head('5. Partner app sign-in + banner size');
  const partnerLogin = (e, p) => call('POST', '/auth/partner/login', { body: { email: e, password: p, deviceName: 'dry check (partner)' } });
  const pl = await partnerLogin(email, 'Reset2026secure');
  ok('partner signs in to the app → 200 with role + permissions', pl.status === 200 && pl.json?.accessToken && pl.json?.user?.platformRole === 'sub_admin' && Array.isArray(pl.json?.user?.platformPermissions), pl);
  const PT = pl.json?.accessToken;
  ok('partner app session opens /platform (panel session)', (await call('GET', '/platform/overview', { token: PT })).status === 200);
  ok('partner app session keeps the same permission checks', denied(await call('GET', '/platform/audit-logs', { token: PT })));
  ok('partner wrong password → 401', (await partnerLogin(email, 'Wrong2026secure')).status === 401);
  const ownerApp = await partnerLogin(SA.email, SA.password);
  ok('owner can’t use partner sign-in → 403 NOT_PARTNER', ownerApp.status === 403 && code(ownerApp) === 'NOT_PARTNER', ownerApp);
  ok('partner sign-in body validated → 400', (await call('POST', '/auth/partner/login', { body: { email: 'x' } })).status === 400);
  ok('partner without banners.manage can’t change banner size → 403', denied(await call('PUT', '/platform/banners/display/member', { token: PT, body: { shape: 'wide', fullWidth: true } })));
  const bd = await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'wide', fullWidth: true } });
  ok('owner sets member banner size wide + full width → 200 (3:1)', bd.status === 200 && bd.json?.shape === 'wide' && bd.json?.aspectRatio === 3 && bd.json?.fullWidth === true, bd);
  const bl = await call('GET', '/platform/banners', { token: OT });
  ok('GET /platform/banners returns display + shapes', bl.json?.display?.member?.shape === 'wide' && bl.json?.display?.vendor?.shape === 'standard' && bl.json?.shapes?.length === 5 && bl.json.shapes.at(-1)?.key === 'custom', bl.json?.display);
  ok('unknown shape → 400', (await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'huge', fullWidth: false } })).status === 400);
  ok('unknown audience → 400/404', [400, 404].includes((await call('PUT', '/platform/banners/display/everyone', { token: OT, body: { shape: 'wide', fullWidth: false } })).status));
  const cu = await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'custom', width: 4, height: 1, fullWidth: false } });
  ok('owner sets a custom size 4:1 → 200 (aspectRatio 4)', cu.status === 200 && cu.json?.shape === 'custom' && cu.json?.width === 4 && cu.json?.height === 1 && cu.json?.aspectRatio === 4, cu);
  ok('custom size shows in GET /banners for the app', (await call('GET', '/platform/banners', { token: OT })).json?.display?.member?.aspectRatio === 4);
  for (const [label, extra] of [['custom without width/height', {}], ['custom taller than square (1:2)', { width: 1, height: 2 }], ['custom wider than 5:1 (6:1)', { width: 6, height: 1 }], ['custom with fractions', { width: 2.5, height: 1 }], ['custom over 100', { width: 200, height: 100 }]])
    ok(`${label} → 400`, (await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'custom', fullWidth: false, ...extra } })).status === 400);
  const wh = await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'tall', width: 9, height: 1, fullWidth: false } });
  ok('width/height ignored for a preset shape', wh.status === 200 && wh.json?.aspectRatio === 2 && wh.json?.width === undefined, wh);
  await call('PUT', '/platform/banners/display/member', { token: OT, body: { shape: 'standard', fullWidth: false } });

  head('6. Add society (onboarding) — sent for approval');
  const addEmail = `adder.${RUN}@nivasa.local`;
  const adder = await call('POST', '/platform/subadmins', { token: OT, body: { name: 'Field Partner', email: addEmail, password: PASSWORD, permissions: ['onboarding.manage', 'applications.manage'] } });
  ok('partner with onboarding.manage created', adder.status === 201, adder);
  const AT = (await login(addEmail, PASSWORD)).json?.accessToken;
  const plan = await upload(AT, '/platform/society-registrations/uploads');
  ok('partner uploads the layout plan → 201', plan.status === 201 && plan.json?._id, plan);
  const doc = await upload(AT, '/platform/society-registrations/uploads');
  const ph = [];
  for (let i = 0; i < 6; i++) ph.push((await upload(AT, '/platform/society-registrations/uploads')).json?._id);
  const pdfPhoto = (await upload(AT, '/platform/society-registrations/uploads', true)).json?._id;
  const base6 = { societyName: `Partner Added Heights ${RUN}`, addressLine: '12 MG Road, Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', phone: '9876543210', email: `office.${RUN}@society.local`, totalUnits: 48, representative: { name: 'Meera Joshi', designation: 'Secretary', phone: '9876543211', email: `sec.${RUN}@society.local` }, location: { lat: 18.5074, lng: 73.8077 }, documents: [doc.json?._id], layoutPlan: plan.json?._id };
  const building = { propertyType: 'building', registrationStatus: 'registered', totalBuildings: 3, totalFloors: 12, chiefPromoter: { name: 'Rohan Patil', phone: '9876543212' }, builder: { name: 'Shree Developers', phone: '9876543213' } };
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: { ...building, totalFloors: undefined } } });
  ok('building without floors → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, layoutPlan: undefined, propertyDetails: building } });
  ok('no layout plan → 400', r.status === 400, r.status);
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building } });
  ok('no society photo → 400 (at least one)', r.status === 400 && r.json?.error?.details?.some((d) => String(d.path).startsWith('photos')), r.json?.error);
  ok('5 society photos → 400 (at most 4)', (await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building, photos: ph.slice(0, 5) } })).status === 400);
  ok('a PDF as society photo → 400', (await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building, photos: [pdfPhoto] } })).status === 400);
  ok('layout plan reused as a photo → 400', (await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building, photos: [base6.layoutPlan] } })).status === 400);
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building, photos: [ph[0], ph[1]] } });
  ok('partner adds a society → 201 submitted', r.status === 201 && r.json?.status === 'submitted' && /^SR-/.test(r.json?.referenceCode), r);
  const regId = r.json?._id;
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, propertyDetails: building, photos: [ph[2]] } });
  ok('same layout plan can’t be reused → 400', r.status === 400, r.status);
  const mine = await call('GET', '/platform/my-society-registrations', { token: AT });
  ok('"Added by me" lists it with status', mine.status === 200 && mine.json?.items?.some((x) => x._id === regId && x.status === 'submitted' && x.propertyType === 'building'), mine.json?.items?.[0]);
  ok('partner without onboarding.manage can’t add → 403', denied(await call('POST', '/platform/society-registrations', { token: PT, body: { ...base6, propertyDetails: building } })));
  const own = await call('POST', `/platform/society-registrations/${regId}/approve`, { token: AT, body: {} });
  ok('partner can’t approve the society they added → 403 OWN_APPLICATION', own.status === 403 && code(own) === 'OWN_APPLICATION', own);
  ok('…nor mark it under review', code(await call('POST', `/platform/society-registrations/${regId}/review`, { token: AT })) === 'OWN_APPLICATION');
  ok('…nor reject it', code(await call('POST', `/platform/society-registrations/${regId}/reject`, { token: AT, body: { reason: 'own check' } })) === 'OWN_APPLICATION');
  const det = await call('GET', `/platform/society-registrations/${regId}`, { token: OT });
  ok('application shows property details, layout plan and who added it', det.json?.propertyDetails?.totalBuildings === 3 && det.json?.propertyDetails?.chiefPromoter?.name === 'Rohan Patil' && det.json?.layoutPlan?.url && det.json?.submittedBy?.name === 'Field Partner' && det.json?.source === 'platform' && det.json?.photos?.length === 2 && det.json.photos[0].url, det.json);
  const appr = await call('POST', `/platform/society-registrations/${regId}/approve`, { token: OT, body: {} });
  ok('owner approves it → society created', appr.status === 200 && appr.json?.society?.code, appr);
  const soc = await call('GET', `/platform/societies/${appr.json?.society?._id}`, { token: OT });
  ok('society keeps property details + layout plan + units', soc.json?.propertyDetails?.propertyType === 'building' && soc.json?.propertyDetails?.builder?.name === 'Shree Developers' && soc.json?.layoutPlan?.url && soc.json?.totalUnits === 48 && soc.json?.photos?.length === 2, soc.json?.propertyDetails);
  const plan2 = await upload(AT, '/platform/society-registrations/uploads');
  r = await call('POST', '/platform/society-registrations', { token: AT, body: { ...base6, societyName: `Partner Plots ${RUN}`, documents: [], layoutPlan: plan2.json?._id, photos: [ph[3]], propertyDetails: { propertyType: 'plot', registrationStatus: 'unregistered', totalBuildings: 4, totalFloors: 2, chiefPromoter: { name: 'Rohan Patil', phone: '9876543212' } } } });
  const plotDet = r.status === 201 ? await call('GET', `/platform/society-registrations/${r.json._id}`, { token: OT }) : r;
  ok('plot layout: buildings / floors dropped, builder optional', r.status === 201 && plotDet.json?.propertyDetails?.propertyType === 'plot' && plotDet.json?.propertyDetails?.totalBuildings === undefined, plotDet.json?.propertyDetails || r);
  await call('POST', `/platform/society-registrations/${r.json?._id}/reject`, { token: OT, body: { reason: 'dry check' } });

  head('7. Partner visits (assign → visited with GPS, own visits, owner sees all)');
  const mkPartner = async (name, permissions) => {
    const e = `${name.toLowerCase().replace(/\W+/g, '.')}.${RUN}@nivasa.local`;
    const c = await call('POST', '/platform/subadmins', { token: OT, body: { name, email: e, password: PASSWORD, permissions } });
    return { id: c.json?._id, token: (await login(e, PASSWORD)).json?.accessToken };
  };
  const field = await mkPartner('Visit Field', ['dashboard.view']);
  const boss = await mkPartner('Visit Manager', ['visits.manage']);
  ok('two partners created (field: no visits permission, manager: visits.manage)', field.id && field.token && boss.id && boss.token);
  const PLAN = { lat: 18.5204, lng: 73.8567, label: 'Reed Rose Society, Pune' };
  const NEAR = { lat: 18.5231, lng: 73.8567, label: 'Shivaji Nagar, Pune' }; // ≈ 300 m north
  ok('partner without visits.view can’t see everyone’s visits → 403', denied(await call('GET', '/platform/visits', { token: field.token })));
  const mine0 = await call('GET', '/platform/my-visits', { token: field.token });
  ok('every partner has My visits (no permission needed) → 200', mine0.status === 200 && Array.isArray(mine0.json?.items), mine0);
  const ownerMine = await call('GET', '/platform/my-visits', { token: OT });
  ok('owner has no My visits → 403 SUB_ADMIN_ONLY', ownerMine.status === 403 && code(ownerMine) === 'SUB_ADMIN_ONLY', ownerMine);
  const plist = await call('GET', '/platform/visits/partners', { token: OT });
  ok('partner picker lists partners (not the owner)', plist.json?.items?.some((p) => p._id === field.id && p.active) && !plist.json.items.some((p) => p._id === ownerId), plist.json?.items?.length);
  ok('assign: unknown society name too short → 400', (await call('POST', '/platform/visits', { token: OT, body: { partnerId: field.id, societyName: 'A' } })).status === 400);
  ok('assign to someone who isn’t a partner (owner) → 400', (await call('POST', '/platform/visits', { token: OT, body: { partnerId: ownerId, societyName: 'Reed Rose' } })).status === 400);
  ok('assign with a bad due date → 400', (await call('POST', '/platform/visits', { token: OT, body: { partnerId: field.id, societyName: 'Reed Rose', dueDate: '25-12-2026' } })).status === 400);
  const v1 = await call('POST', '/platform/visits', { token: OT, body: { partnerId: field.id, societyName: `Reed Rose ${RUN}`, address: 'FC Road, Pune', location: PLAN, instructions: 'Meet the secretary', dueDate: '2026-12-31' } });
  ok('owner assigns a visit → 201 assigned with planned spot', v1.status === 201 && v1.json?.status === 'assigned' && v1.json.source === 'assigned' && v1.json.partner?._id === field.id && v1.json.location?.lat === PLAN.lat && v1.json.assignedBy?._id === ownerId, v1);
  ok('field partner sees a My visits badge (1 to do)', (await call('GET', '/platform/overview', { token: field.token })).json?.counts?.myOpenVisits === 1);
  const todo = await call('GET', '/platform/my-visits?status=assigned', { token: field.token });
  ok('…and the visit under To visit', todo.json?.items?.some((x) => x._id === v1.json?._id && x.instructions === 'Meet the secretary') && todo.json.counts?.assigned === 1, todo.json);
  const one = await call('GET', `/platform/my-visits/${v1.json?._id}`, { token: field.token });
  ok('partner opens their visit → 200; another partner → 404', one.status === 200 && one.json?.societyName?.startsWith('Reed Rose') && (await call('GET', `/platform/my-visits/${v1.json?._id}`, { token: boss.token })).status === 404, one);
  ok('another partner can’t mark it visited → 404', (await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: boss.token, body: { location: NEAR, outcome: 'interested' } })).status === 404);
  ok('visited without a location → 400', (await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { outcome: 'interested' } })).status === 400);
  ok('visited without an outcome → 400', (await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { location: NEAR } })).status === 400);
  ok('outcome "other" needs a note → 400', (await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { location: NEAR, outcome: 'other' } })).status === 400);
  ok('location out of range → 400', (await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { location: { lat: 123, lng: 73 }, outcome: 'interested' } })).status === 400);
  const done = await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { location: NEAR, accuracyM: 14.6, outcome: 'not_interested', note: 'He don’t have interest' } });
  ok('partner marks it visited with GPS + note → visited, ≈300 m from the plan', done.status === 200 && done.json?.status === 'visited' && done.json.visitLocation?.lat === NEAR.lat && done.json.accuracyM === 15 && Math.abs(done.json.distanceM - 300) < 15 && done.json.outcomeLabel === 'Not interested' && done.json.note === 'He don’t have interest' && done.json.visitedAt, done.json);
  const again = await call('POST', `/platform/my-visits/${v1.json?._id}/visit`, { token: field.token, body: { location: NEAR, outcome: 'interested' } });
  ok('second tap / second phone → 409 VISIT_CLOSED (recorded once)', again.status === 409 && code(again) === 'VISIT_CLOSED', again);
  ok('a visited visit can’t be edited or cancelled → 409', (await call('PATCH', `/platform/visits/${v1.json?._id}`, { token: OT, body: { societyName: 'Changed' } })).status === 409 && (await call('POST', `/platform/visits/${v1.json?._id}/cancel`, { token: OT, body: {} })).status === 409);
  ok('badge back to 0', (await call('GET', '/platform/overview', { token: field.token })).json?.counts?.myOpenVisits === 0);
  ok('own visit needs a society name → 400', (await call('POST', '/platform/my-visits', { token: field.token, body: { location: NEAR, outcome: 'interested' } })).status === 400);
  const ownVisit = await call('POST', '/platform/my-visits', { token: field.token, body: { societyName: `Green Park ${RUN}`, location: NEAR, outcome: 'follow_up', note: 'Call back Monday' } });
  ok('partner logs a visit on the spot → 201 self, no distance', ownVisit.status === 201 && ownVisit.json?.source === 'self' && ownVisit.json.status === 'visited' && ownVisit.json.distanceM === null && ownVisit.json.assignedBy === null, ownVisit.json);
  ok('unknown fields refused (strict) → 400', (await call('POST', '/platform/my-visits', { token: field.token, body: { societyName: 'Green Park', location: NEAR, outcome: 'interested', partner: boss.id } })).status === 400);
  const v2 = await call('POST', '/platform/visits', { token: boss.token, body: { partnerId: field.id, societyName: `Lake View ${RUN}` } });
  ok('partner with visits.manage assigns too → 201 (no planned spot needed)', v2.status === 201 && v2.json?.assignedBy?._id === boss.id && v2.json.location === null, v2);
  const ed = await call('PATCH', `/platform/visits/${v2.json?._id}`, { token: boss.token, body: { dueDate: '2027-01-05', location: PLAN, instructions: 'Ask for the chairman' } });
  ok('manager edits it (due date, spot, instructions) → 200', ed.status === 200 && ed.json?.dueDate === '2027-01-05' && ed.json.location?.lng === PLAN.lng, ed);
  ok('edit with nothing → 400', (await call('PATCH', `/platform/visits/${v2.json?._id}`, { token: boss.token, body: {} })).status === 400);
  const cx = await call('POST', `/platform/visits/${v2.json?._id}/cancel`, { token: boss.token, body: { reason: 'Society merged' } });
  ok('manager cancels it → cancelled (kept, with reason)', cx.status === 200 && cx.json?.status === 'cancelled' && cx.json.cancelReason === 'Society merged', cx);
  ok('partner can’t mark a cancelled visit → 409', (await call('POST', `/platform/my-visits/${v2.json?._id}/visit`, { token: field.token, body: { location: NEAR, outcome: 'interested' } })).status === 409);
  ok('field partner can’t assign (no visits.manage) → 403', denied(await call('POST', '/platform/visits', { token: field.token, body: { partnerId: field.id, societyName: 'Self assign' } })));
  const all = await call('GET', `/platform/visits?partner=${field.id}`, { token: OT });
  ok('owner sees all of this partner’s visits with counts', all.json?.total === 3 && all.json.counts?.visited === 2 && all.json.counts?.cancelled === 1 && all.json.items.every((x) => x.partner?.name === 'Visit Field'), all.json?.counts);
  const vis = await call('GET', `/platform/visits?partner=${field.id}&status=visited&q=reed`, { token: boss.token });
  ok('filter by status + society name search', vis.json?.items?.length === 1 && vis.json.items[0].note === 'He don’t have interest', vis.json?.items?.length);
  const aud = await call('GET', '/platform/audit-logs?limit=40', { token: OT });
  ok('audited: assigned, completed, logged, updated, cancelled', ['platform.visit_assigned', 'platform.visit_completed', 'platform.visit_logged', 'platform.visit_updated', 'platform.visit_cancelled'].every((a) => aud.json?.items?.some((x) => x.action === a)), aud.json?.items?.map((x) => x.action).slice(0, 12));
  head('8. Partner dashboard (owner only): insights, per-partner table, reports');
  ok('a partner (even with visits.manage) can’t open the partner dashboard → 403 OWNER_ONLY', ((r) => r.status === 403 && code(r) === 'OWNER_ONLY')(await call('GET', '/platform/partner-insights', { token: boss.token })));
  ok('unknown range → 400', (await call('GET', '/platform/partner-insights?range=forever', { token: OT })).status === 400);
  ok('custom range without dates → 400', (await call('GET', '/platform/partner-insights?range=custom', { token: OT })).status === 400);
  ok('custom range from after to → 400', (await call('GET', '/platform/partner-insights?range=custom&from=2026-12-20&to=2026-12-01', { token: OT })).status === 400);
  const ins = await call('GET', '/platform/partner-insights?range=today', { token: OT });
  const frow = ins.json?.partners?.find((x) => x._id === field.id);
  ok('today: field partner row → 2 visited today (1 on the spot, 1 from assigned), 1 cancelled, outcomes', ins.status === 200 && frow?.visits?.today === 2 && frow.visits.visited === 2 && frow.visits.selfLogged === 1 && frow.visits.fromAssigned === 1 && frow.visits.cancelled === 1 && frow.visits.outcomes.not_interested === 1 && frow.visits.outcomes.follow_up === 1 && frow.visits.lastVisitAt, frow?.visits);
  ok('…distance average from the planned visit (≈300 m), none flagged far', Math.abs((frow?.visits?.avgDistanceM || 0) - 300) < 15 && frow.visits.far === 0, frow?.visits?.avgDistanceM);
  ok('…row has societies, vendors, earnings, sign-in, permissions', frow?.societies && frow.vendors && Number.isInteger(frow.earnings?.earnedPaise) && frow.permissions === 1 && frow.joinedAt, frow);
  ok('summary: visits today ≥ 2, partners out today ≥ 1, every partner listed', ins.json?.summary?.visitsToday >= 2 && ins.json.summary.partnersVisitingToday >= 1 && ins.json.summary.partners === ins.json.partners.length, ins.json?.summary);
  ok('today: daily chart covers 14 days ending today with today’s visits', ins.json?.daily?.length === 14 && ins.json.daily[13].date === ins.json.range.to && ins.json.daily[13].visits >= 2 && ins.json.daily[13].partners >= 1);
  const adder6 = ins.json?.partners?.find((x) => x.email === addEmail);
  ok('the partner who added societies shows them (added / approved / rejected)', adder6?.societies?.added >= 2 && adder6.societies.approved >= 1 && adder6.societies.rejected >= 1, adder6?.societies);
  const allIns = await call('GET', '/platform/partner-insights?range=all&details=1', { token: OT });
  ok('all time + details: report rows include every visit with note and source', allIns.status === 200 && allIns.json?.range?.from === null && allIns.json.daily.length === 30 && allIns.json.visits?.some((v) => v.note === 'He don’t have interest' && v.source === 'assigned' && v.distanceM > 0) && allIns.json.visits.some((v) => v.source === 'self' && v.outcome === 'follow_up') && allIns.json.visits.some((v) => v.status === 'cancelled'), allIns.json?.visits?.length);
  const old = await call('GET', '/platform/partner-insights?range=custom&from=2020-01-01&to=2020-01-31', { token: OT });
  ok('an old custom range has no visits but still lists every partner', old.status === 200 && old.json?.summary?.visited === 0 && old.json.partners.length === ins.json.partners.length && old.json.daily.length === 31, old.json?.summary);
  const regRows = (allIns.json?.registrations || []).filter((g) => g.partnerEmail === addEmail);
  ok('all time + details: societies the partner registered, with status and contact email / phone', regRows.length >= 2 && regRows.some((g) => g.status === 'approved') && regRows.some((g) => g.status === 'rejected') && regRows.every((g) => g.societyName && g.email && g.contactEmail && g.contactPhone && g.createdAt), regRows[0]);
  const onePartner = await call('GET', `/platform/partner-insights?range=all&details=1&partner=${field.id}`, { token: OT });
  ok('one partner’s report: only that partner, their visits and phone field', onePartner.status === 200 && onePartner.json?.partners?.length === 1 && onePartner.json.partners[0]._id === field.id && 'phone' in onePartner.json.partners[0] && onePartner.json.visits.length === 3 && onePartner.json.visits.every((v) => v.partnerEmail === onePartner.json.partners[0].email) && Array.isArray(onePartner.json.registrations), onePartner.json?.partners?.length);
  ok('one partner’s report: unknown partner → 404, bad id → 400', (await call('GET', `/platform/partner-insights?partner=${FAKE}`, { token: OT })).status === 404 && (await call('GET', '/platform/partner-insights?partner=nope', { token: OT })).status === 400);
  ok('summary never includes secrets / passwords', !/passwordHash|accountEnc/.test(JSON.stringify(allIns.json || {})));

  await call('POST', `/platform/subadmins/${field.id}/status`, { token: OT, body: { status: 'disabled' } });
  ok('can’t assign to a disabled partner → 400', (await call('POST', '/platform/visits', { token: OT, body: { partnerId: field.id, societyName: 'Disabled test' } })).status === 400);
  await call('POST', `/platform/subadmins/${boss.id}/status`, { token: OT, body: { status: 'disabled' } });

  const dis = await call('POST', `/platform/subadmins/${sub._id}/status`, { token: OT, body: { status: 'disabled' } });
  ok('owner disables sub-admin → 200', dis.status === 200 && dis.json?.status === 'disabled', dis);
  ok('disabled: session ended at once → 401', (await call('GET', '/platform/vendors', { token: ST })).status === 401);
  ok('disabled: can’t sign in', (await login(email, 'Reset2026secure')).status >= 400);
  ok('disabled: partner app session ended + can’t sign in', (await call('GET', '/platform/overview', { token: PT })).status === 401 && (await partnerLogin(email, 'Reset2026secure')).status >= 400);
  const en = await call('POST', `/platform/subadmins/${sub._id}/status`, { token: OT, body: { status: 'active' } });
  ok('owner enables again → can sign in', en.status === 200 && (await login(email, 'Reset2026secure')).status === 200);
  const final = await call('GET', '/platform/subadmins', { token: OT });
  const row = final.json?.items?.find((x) => x._id === sub._id);
  ok('list shows status, permissions, last sign-in', row?.status === 'active' && row?.permissions?.length === 2 && row?.lastLoginAt, row);
  ok('non-sub-admin id → 404', (await call('POST', `/platform/subadmins/${FAKE}/status`, { token: OT, body: { status: 'disabled' } })).status === 404);
  await call('POST', `/platform/subadmins/${sub._id}/status`, { token: OT, body: { status: 'disabled' } }); // leave the test account off
}

main()
  .catch((e) => ok('checker crashed', false, e.stack))
  .finally(() => {
    const failed = results.filter((x) => !x.pass).length;
    console.log(`\nsubadmin-check: ${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
  });
