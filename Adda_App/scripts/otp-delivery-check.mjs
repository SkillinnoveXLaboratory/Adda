#!/usr/bin/env node
/**
 * Dry check for skills/email-otp-auth, skills/delivery-partners and skills/app-banners.
 *
 * Needs a SECOND local API with the email code step and the in-memory mail outbox:
 *   PORT=3014 PUBLIC_API_BASE_URL=http://localhost:3014 MAIL_TEST_OUTBOX=true \  (the code step is on by default when email is set up)
 *   (+ the usual local env: dev DB, KYC_ENCRYPTION_KEY, RESIDENT_PASSWORD_LOGIN)
 *   node scripts/otp-delivery-check.mjs http://localhost:3014 [ownerEmail] [ownerPassword]
 * LOCAL only — never production / Atlas.
 */
import { Buffer } from 'node:buffer';
import { superAdminLogin } from './sa-login.mjs';

const [BASE = 'http://localhost:3014', SA_EMAIL = 'admin@addaapp.local', SA_PASSWORD = 'DevAdmin12345'] = process.argv.slice(2);
if (/adda\.skillinnovex\.in|mongodb\.net|vercel\.app/.test(BASE)) {
  console.error('Refusing to run against production. Use a local backend.');
  process.exit(2);
}
const API = `${BASE.replace(/\/$/, '')}/api/v1`;
const RUN = Date.now().toString(36);
const STAMP = Date.now();
const PASSWORD = 'OtpCheck12345';

let passed = 0;
const failed = [];
const check = (name, cond, detail) => {
  if (cond) passed += 1;
  else failed.push(name);
  console.log(`${cond ? '✓' : '✗'} ${name}${!cond && detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)}` : ''}`);
  return Boolean(cond);
};
const head = (s) => console.log(`\n== ${s}`);

async function call(method, p, { token, body, form, redirect } = {}, attempt = 0) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}${p}`, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)), redirect: redirect || 'follow' });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  if (res.status === 429 && json?.error?.code === 'TOO_MANY_REQUESTS' && !/wait \d+s|in an hour/.test(json.error.message || '') && attempt < 6) {
    await new Promise((r) => setTimeout(r, 15_000));
    return call(method, p, { token, body, form, redirect }, attempt + 1);
  }
  return { status: res.status, body: json, headers: res.headers };
}
const code = (r) => r.body?.error?.code;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Latest 6-digit code mailed to `to` (MAIL_TEST_OUTBOX). */
async function mailedCode(to) {
  const r = await call('GET', `/dev/outbox?to=${encodeURIComponent(to)}`);
  const last = r.body?.items?.at(-1);
  return { code: last?.text?.match(/\b(\d{6})\b/)?.[1] || null, subject: last?.subject || null, count: r.body?.items?.length || 0, status: r.status };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
async function upload(token, purpose, path = '/uploads') {
  const form = new FormData();
  form.append('purpose', purpose);
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'x.png');
  return call('POST', path, { token, form });
}
const D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
const withVerhoeff = (b) => b + INV[b.split('').reverse().reduce((c, d, i) => D[c][P[(i + 1) % 8][Number(d)]], 0)];
const phoneFor = (n) => `9${String(STAMP + n * 7919).slice(-9)}`;
const mailFor = (n) => `otp${n}.${RUN}@check.local`;
const register = (n, name, accountType) => call('POST', '/auth/resident/register', { body: { email: mailFor(n), phone: phoneFor(n), name, password: PASSWORD, ...(accountType ? { accountType } : {}) } });

/** Full sign-in through the email code: password → 202 → code from the outbox → session. */
async function otpLogin(emailAddr, password, accountType, path = '/auth/resident/login') {
  const r1 = await call('POST', path, { body: { email: emailAddr, password, ...(accountType ? { accountType } : {}) } });
  if (r1.status !== 202) return { r1 };
  const { code: c } = await mailedCode(emailAddr);
  const r2 = await call('POST', '/auth/login/verify', { body: { challengeId: r1.body.challengeId, code: c } });
  return { r1, r2, token: r2.body?.accessToken };
}

try {
  const owner = await superAdminLogin(API, SA_EMAIL, SA_PASSWORD);
  if (owner.status !== 200) throw new Error(`Owner sign-in failed (${owner.status}). Create the local owner first.`);
  const T = owner.body.accessToken;

  // ================================================================ email code sign-in
  head('Email code after the password (members)');
  const m = await register(1, `Otp Member ${RUN}`);
  check('sign-up still gives a session (no code at sign-up)', m.status === 201 && !!m.body?.accessToken, m.body);
  const wrongPw = await call('POST', '/auth/resident/login', { body: { email: mailFor(1), password: 'WrongPass12345' } });
  check('wrong password → 401, no code mailed', wrongPw.status === 401 && (await mailedCode(mailFor(1))).count === 0, wrongPw.body);
  const l1 = await call('POST', '/auth/resident/login', { body: { email: mailFor(1), password: PASSWORD, accountType: 'member' } });
  check('right password → 202 otpRequired, no tokens, masked email', l1.status === 202 && l1.body?.otpRequired === true && !l1.body.accessToken && /•••@check\.local$/.test(l1.body.email || '') && l1.body.resendInSeconds > 0, l1.body);
  const mail1 = await mailedCode(mailFor(1));
  check('a 6-digit code was emailed', /^\d{6}$/.test(mail1.code || '') && /sign-in code/.test(mail1.subject || ''), mail1);
  const l1again = await call('POST', '/auth/resident/login', { body: { email: mailFor(1), password: PASSWORD, accountType: 'member' } });
  check('tapping Login again right away reuses the same code (no second email)', l1again.status === 202 && l1again.body?.challengeId === l1.body?.challengeId && (await mailedCode(mailFor(1))).count === mail1.count, { a: l1again.body, count: mail1.count });
  const bad = await call('POST', '/auth/login/verify', { body: { challengeId: l1.body?.challengeId, code: mail1.code === '000000' ? '111111' : '000000' } });
  check('wrong code → 400 OTP_INCORRECT with attempts left', bad.status === 400 && code(bad) === 'OTP_INCORRECT' && /4 attempts left/.test(bad.body?.error?.message || ''), bad.body);
  check('letters as code → 400', (await call('POST', '/auth/login/verify', { body: { challengeId: l1.body?.challengeId, code: 'abcdef' } })).status === 400);
  const early = await call('POST', '/auth/login/resend', { body: { challengeId: l1.body?.challengeId } });
  check('resend inside the cooldown → 429 with the wait', early.status === 429 && /wait \d+s/.test(early.body?.error?.message || ''), early.body);
  const v1 = await call('POST', '/auth/login/verify', { body: { challengeId: l1.body?.challengeId, code: mail1.code } });
  check('right code → session + profile', v1.status === 200 && !!v1.body?.accessToken && v1.body.user?.accountType === 'member', v1.body);
  check('the session works', (await call('GET', '/me', { token: v1.body?.accessToken })).status === 200);
  const reuse = await call('POST', '/auth/login/verify', { body: { challengeId: l1.body?.challengeId, code: mail1.code } });
  check('same code twice → 400 OTP_INVALID', reuse.status === 400 && code(reuse) === 'OTP_INVALID', reuse.body);
  // Lockout: 5 wrong codes.
  await wait(46_000);
  const l2 = await call('POST', '/auth/resident/login', { body: { email: mailFor(1), password: PASSWORD } });
  let last;
  for (let i = 0; i < 5; i++) last = await call('POST', '/auth/login/verify', { body: { challengeId: l2.body?.challengeId, code: '999999' === (await mailedCode(mailFor(1))).code ? '888888' : '999999' } });
  check('5 wrong codes → 429 OTP_LOCKED', last?.status === 429 && code(last) === 'OTP_LOCKED', last?.body);
  const afterLock = await call('POST', '/auth/login/verify', { body: { challengeId: l2.body?.challengeId, code: (await mailedCode(mailFor(1))).code } });
  check('…then even the right code is refused', afterLock.status === 400 && code(afterLock) === 'OTP_INVALID', afterLock.body);
  await wait(46_000);
  const rs = await call('POST', '/auth/login/resend', { body: { challengeId: l2.body?.challengeId } });
  const mailRs = await mailedCode(mailFor(1));
  check('resend after the cooldown → new challenge + new code', rs.status === 200 && rs.body?.challengeId && rs.body.challengeId !== l2.body?.challengeId && /^\d{6}$/.test(mailRs.code || ''), rs.body);
  check('…and the new code signs in', (await call('POST', '/auth/login/verify', { body: { challengeId: rs.body?.challengeId, code: mailRs.code } })).status === 200);
  const oldApp = await call('POST', '/auth/resident/login', { body: { phone: phoneFor(1), password: PASSWORD } });
  check('old app build (mobile sign-in) → 426 UPDATE_REQUIRED', oldApp.status === 426 && code(oldApp) === 'UPDATE_REQUIRED', oldApp.body);
  const adminApp = await call('POST', '/auth/resident/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
  check('Master Admin email in the app → 403, no code', adminApp.status === 403 && code(adminApp) === 'NOT_RESIDENT_ACCOUNT', adminApp.body);
  await register(2, `Otp Vendor ${RUN}`, 'vendor');
  const vMismatch = await call('POST', '/auth/resident/login', { body: { email: mailFor(2), password: PASSWORD, accountType: 'member' } });
  check('vendor choosing Member → 403 ACCOUNT_TYPE_MISMATCH before any code', vMismatch.status === 403 && code(vMismatch) === 'ACCOUNT_TYPE_MISMATCH' && (await mailedCode(mailFor(2))).count === 0, vMismatch.body);
  const vLogin = await otpLogin(mailFor(2), PASSWORD, 'vendor');
  check('vendor signs in with the email code', vLogin.r1?.status === 202 && vLogin.r2?.status === 200 && vLogin.r2.body?.user?.accountType === 'vendor', vLogin.r2?.body || vLogin.r1?.body);

  // ================================================================ forgot password
  head('Forgot password by email code');
  const fUnknown = await call('POST', '/auth/password/forgot', { body: { email: `nobody.${RUN}@check.local` } });
  const fReal = await call('POST', '/auth/password/forgot', { body: { email: mailFor(1) } });
  check('unknown and real email get the same answer shape', fUnknown.status === 200 && fReal.status === 200 && Object.keys(fUnknown.body || {}).sort().join() === Object.keys(fReal.body || {}).sort().join(), { a: fUnknown.body, b: fReal.body });
  check('no mail is sent for an unknown email', (await mailedCode(`nobody.${RUN}@check.local`)).count === 0);
  const fMail = await mailedCode(mailFor(1));
  check('reset code emailed', /reset code/.test(fMail.subject || '') && /^\d{6}$/.test(fMail.code || ''), fMail);
  const wrongCode = fMail.code === '000000' ? '111111' : '000000';
  check('step 2: wrong code → OTP_INCORRECT (no new-password step)', code(await call('POST', '/auth/password/verify-otp', { body: { challengeId: fReal.body?.challengeId, code: wrongCode } })) === 'OTP_INCORRECT');
  check('fake challenge (unknown email) → OTP_INVALID', code(await call('POST', '/auth/password/verify-otp', { body: { challengeId: fUnknown.body?.challengeId, code: '123456' } })) === 'OTP_INVALID');
  check('step 3 without a verified code (made-up token) → RESET_EXPIRED', code(await call('POST', '/auth/password/reset-otp', { body: { resetToken: 'x'.repeat(43), password: 'NewPass2026xyz' } })) === 'RESET_EXPIRED');
  const fv = await call('POST', '/auth/password/verify-otp', { body: { challengeId: fReal.body?.challengeId, code: fMail.code } });
  const resetToken = fv.body?.resetToken;
  check('step 2: right code → one-time reset token (15 min)', fv.status === 200 && typeof resetToken === 'string' && resetToken.length >= 20 && fv.body.expiresInSeconds === 900, fv.body);
  check('the same code can’t be verified twice', code(await call('POST', '/auth/password/verify-otp', { body: { challengeId: fReal.body?.challengeId, code: fMail.code } })) === 'OTP_INVALID');
  check('step 3: weak new password → 400 (token still usable)', (await call('POST', '/auth/password/reset-otp', { body: { resetToken, password: 'onlyletterslong' } })).status === 400);
  const reset = await call('POST', '/auth/password/reset-otp', { body: { resetToken, password: 'NewPass2026xyz' } });
  check('step 3: token + strong password → password changed', reset.status === 200 && reset.body?.ok === true, reset.body);
  check('the reset token works only once', code(await call('POST', '/auth/password/reset-otp', { body: { resetToken, password: 'NewPass2026abc' } })) === 'RESET_EXPIRED');
  check('old sessions are signed out', (await call('GET', '/me', { token: v1.body?.accessToken })).status === 401);
  check('old password refused', (await call('POST', '/auth/resident/login', { body: { email: mailFor(1), password: PASSWORD } })).status === 401);
  await wait(46_000);
  const relog = await otpLogin(mailFor(1), 'NewPass2026xyz');
  check('new password + code signs in', relog.r2?.status === 200, relog.r2?.body || relog.r1?.body);
  const M = relog.token;

  check('Google sign-in is removed (no /auth/google routes)', (await call('GET', '/auth/google/start?accountType=member', { redirect: 'manual' })).status === 404);

  // ================================================================ banners
  head('Banners (Master Admin → app)');
  const img = await upload(T, 'banner', '/platform/banners/uploads');
  check('owner uploads a banner image → public URL', img.status === 201 && !!img.body?._id && !String(img.body.url).includes('sig='), img.body);
  check('bad image id → 400', (await call('POST', '/platform/banners', { token: T, body: { audience: 'member', imageId: '0123456789abcdef01234567' } })).status === 400);
  const b1 = await call('POST', '/platform/banners', { token: T, body: { audience: 'member', imageId: img.body?._id, title: `Diwali ${RUN}` } });
  const b2 = await call('POST', '/platform/banners', { token: T, body: { audience: 'member', imageId: img.body?._id, title: `Second ${RUN}` } });
  const bv = await call('POST', '/platform/banners', { token: T, body: { audience: 'vendor', imageId: img.body?._id, title: `Vendor ${RUN}` } });
  check('owner adds member + vendor banners', b1.status === 201 && b2.status === 201 && bv.status === 201 && b2.body.sort > b1.body.sort, b1.body);
  const appM = await call('GET', '/banners', { token: M });
  check('member sees member banners only, in order, with image URLs', appM.status === 200 && appM.body.items.some((x) => x._id === b1.body?._id) && !appM.body.items.some((x) => x._id === bv.body?._id) && appM.body.items.every((x) => x.imageUrl), appM.body);
  const appV = await call('GET', '/banners?audience=member', { token: vLogin.token });
  check('vendor sees vendor banners only (query can’t widen it)', appV.body?.items?.some((x) => x._id === bv.body?._id) && !appV.body.items.some((x) => x._id === b1.body?._id), appV.body);
  await call('PATCH', `/platform/banners/${b1.body?._id}`, { token: T, body: { active: false } });
  check('turned-off banner disappears from the app', !(await call('GET', '/banners', { token: M })).body?.items?.some((x) => x._id === b1.body?._id));
  check('PATCH with nothing → 400', (await call('PATCH', `/platform/banners/${b1.body?._id}`, { token: T, body: {} })).status === 400);
  const subEmail = `banner.view.${RUN}@check.local`;
  await call('POST', '/platform/subadmins', { token: T, body: { name: 'Banner viewer', email: subEmail, password: 'Helper2026secure', permissions: ['banners.view'] } });
  const ST = (await superAdminLogin(API, subEmail, 'Helper2026secure')).body?.accessToken;
  check('sub-admin with banners.view lists banners', (await call('GET', '/platform/banners', { token: ST })).status === 200);
  check('…but can’t add, change or delete (403)', [await call('POST', '/platform/banners', { token: ST, body: { audience: 'member', imageId: img.body?._id } }), await call('PATCH', `/platform/banners/${b2.body?._id}`, { token: ST, body: { active: false } }), await call('DELETE', `/platform/banners/${b2.body?._id}`, { token: ST })].every((r) => r.status === 403));
  check('member token can’t manage banners', [401, 403].includes((await call('GET', '/platform/banners', { token: M })).status));
  // Video banners (MP4 / WebM): banner uploads only; the app gets them only when it asks with ?media=video.
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(0x400, 1)]);
  const vform = (buf, type, name, purpose) => {
    const form = new FormData();
    if (purpose) form.append('purpose', purpose);
    form.append('file', new Blob([buf], { type }), name);
    return form;
  };
  const vid = await call('POST', '/platform/banners/uploads', { token: T, form: vform(MP4, 'video/mp4', 'x.mp4') });
  check('owner uploads an MP4 banner video → 201 video/mp4', vid.status === 201 && vid.body?.mimeType === 'video/mp4', vid.body);
  const webm = await call('POST', '/platform/banners/uploads', { token: T, form: vform(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 2)]), 'video/webm', 'x.webm') });
  check('…and a WebM video → 201', webm.status === 201 && webm.body?.mimeType === 'video/webm', webm.body);
  check('video refused for other uploads (KYC) → 400', (await call('POST', '/uploads', { token: vLogin.token, form: vform(MP4, 'video/mp4', 'x.mp4', 'kyc') })).status === 400);
  const big = await call('POST', '/platform/banners/uploads', { token: T, form: vform(Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), 'image/png', 'big.png') });
  check('banner image over 5 MB → 400', big.status === 400, big.body);
  const bvid = await call('POST', '/platform/banners', { token: T, body: { audience: 'member', imageId: vid.body?._id, title: `Video ${RUN}` } });
  check('owner adds a video banner → mediaType video + videoUrl', bvid.status === 201 && bvid.body?.mediaType === 'video' && !!bvid.body.videoUrl && bvid.body.imageUrl === null, bvid.body);
  const legacyApp = await call('GET', '/banners', { token: M });
  check('older app (no ?media=video) never gets the video', legacyApp.status === 200 && !legacyApp.body.items.some((x) => x._id === bvid.body?._id), legacyApp.body);
  const newApp = await call('GET', '/banners?media=video', { token: M });
  const vItem = newApp.body?.items?.find((x) => x._id === bvid.body?._id);
  check('new app (?media=video) gets it with a playable URL', vItem?.mediaType === 'video' && !!vItem.videoUrl, newApp.body);
  // Fetch from the server under test (PUBLIC_API_BASE_URL in .env may name the live domain).
  const vUrl = vItem?.videoUrl && vItem.videoUrl.replace(/^.*?\/media\//, `${BASE.replace(/\/$/, '')}/media/`);
  if (vUrl) {
    const full = await fetch(vUrl);
    check('video URL serves video/mp4 with Accept-Ranges', full.status === 200 && full.headers.get('content-type')?.startsWith('video/mp4') && full.headers.get('accept-ranges') === 'bytes', [...full.headers]);
    const part = await fetch(vUrl, { headers: { Range: 'bytes=0-99' } });
    const partLen = (await part.arrayBuffer()).byteLength;
    check('Range request → 206 with Content-Range (iPhone playback)', part.status === 206 && partLen === 100 && part.headers.get('content-range') === `bytes 0-99/${MP4.length}`, [part.status, partLen, part.headers.get('content-range')]);
    const tail = await fetch(vUrl, { headers: { Range: 'bytes=-10' } });
    check('suffix Range (last 10 bytes) → 206', tail.status === 206 && (await tail.arrayBuffer()).byteLength === 10);
    check('Range past the end → 416', (await fetch(vUrl, { headers: { Range: `bytes=${MP4.length + 10}-` } })).status === 416);
  }
  await call('DELETE', `/platform/banners/${bvid.body?._id}`, { token: T });
  check('owner deletes a banner', (await call('DELETE', `/platform/banners/${b2.body?._id}`, { token: T })).status === 200 && !(await call('GET', '/banners', { token: M })).body?.items?.some((x) => x._id === b2.body?._id));

  // ================================================================ delivery partners
  head('Delivery partners: vendor adds, assigns; partner delivers with the customer code');
  const V = vLogin.token;
  const vId = vLogin.r2?.body?.user?._id;
  const docs = [];
  for (let i = 0; i < 3; i++) docs.push((await upload(V, 'kyc')).body?._id);
  await call('PUT', '/vendor/kyc', { token: V, body: { businessName: `Otp Kirana ${RUN}`, businessType: 'individual', city: 'Pune', address: '1 Market Road', pan: `ABCPE${String(STAMP).slice(-4)}F`, aadhaar: withVerhoeff(`3${String(STAMP).slice(-10)}`), bankAccountHolder: 'Asha Patil', bankAccountNumber: `6001${String(STAMP).slice(-8)}`, bankIfsc: 'HDFC0001234', bankName: 'HDFC', panPhoto: docs[0], aadhaarFront: docs[1], aadhaarBack: docs[2], consent: true } });
  check('vendor KYC approved by the owner', (await call('POST', `/platform/vendors/${vId}/kyc`, { token: T, body: { decision: 'approved' } })).status === 200);
  await call('PATCH', `/platform/vendors/${vId}/pricing`, { token: T, body: { commissionPercent: 20, memberDiscountPercent: 50 } });
  const DP = '/vendor/delivery-partners';
  const pBody = { name: 'Raju Delivery', email: `raju.${RUN}@check.local`, password: 'Deliver2026ok', phone: phoneFor(40), feePaise: 4000 };
  check('fee with paise fractions → 400', (await call('POST', DP, { token: V, body: { ...pBody, feePaise: 40.5 } })).status === 400);
  check('weak password → 400', (await call('POST', DP, { token: V, body: { ...pBody, password: 'onlyletterslong' } })).status === 400);
  check('member can’t add partners → 403', (await call('POST', DP, { token: M, body: pBody })).status === 403);
  check('email of another account → 409 EMAIL_EXISTS', code(await call('POST', DP, { token: V, body: { ...pBody, email: mailFor(1) } })) === 'EMAIL_EXISTS');
  const p1 = await call('POST', DP, { token: V, body: pBody });
  check('vendor adds a partner (₹40 per delivery) → 201, no password hash', p1.status === 201 && p1.body?.feePaise === 4000 && p1.body.wallet?.balancePaise === 0 && !JSON.stringify(p1.body).includes('passwordHash'), p1.body);
  const p2 = await call('POST', DP, { token: V, body: { ...pBody, name: 'Second Rider', email: `rider2.${RUN}@check.local`, phone: phoneFor(41), feePaise: 3000 } });
  const list = await call('GET', DP, { token: V });
  check('vendor lists own partners with wallets', list.body?.items?.length === 2 && list.body.items.every((x) => x.wallet), list.body);
  const pMismatch = await call('POST', '/auth/resident/login', { body: { email: pBody.email, password: pBody.password, accountType: 'member' } });
  check('partner choosing Member → ACCOUNT_TYPE_MISMATCH', code(pMismatch) === 'ACCOUNT_TYPE_MISMATCH', pMismatch.body);
  const pl = await otpLogin(pBody.email, pBody.password, 'delivery');
  check('partner signs in (email + code) as a delivery partner', pl.r2?.status === 200 && pl.r2.body?.user?.accountType === 'delivery' && pl.r2.body.delivery?.feePaise === 4000, pl.r2?.body || pl.r1?.body);
  const PT = pl.token;
  check('partner is fenced off member screens (403 DELIVERY_ACCOUNT)', code(await call('GET', '/products', { token: PT })) === 'DELIVERY_ACCOUNT');
  check('partner can’t use vendor screens', [403].includes((await call('GET', '/vendor/orders', { token: PT })).status));
  check('member can’t open delivery screens → 403 DELIVERY_ONLY', code(await call('GET', '/delivery/orders', { token: M })) === 'DELIVERY_ONLY');
  const me = await call('GET', '/delivery/me', { token: PT });
  check('partner sees the shop and an empty wallet', me.status === 200 && me.body?.shop?.name && me.body.wallet?.earnedPaise === 0, me.body);
  // A product + a COD delivery order from the member.
  const cats = await call('GET', '/products/categories', { token: M });
  const prod = await call('POST', '/products', { token: V, body: { categoryId: cats.body?.items?.[0]?._id, title: `Rice ${RUN}`, description: 'Long grain', pricePaise: 100000, unit: '5 kg', stock: 10, maxPerOrder: 3, delivery: true, pickup: true, deliveryChargePaise: 0 } });
  await call('POST', `/platform/listings/product/${prod.body?._id}/moderate`, { token: T, body: { decision: 'approved' } });
  const o1 = await call('POST', `/products/${prod.body?._id}/orders`, { token: M, body: { quantity: 1, fulfilment: 'delivery', address: 'Flat 4, Lake View, Pune', paymentMethod: 'cod' } });
  const pick = await call('POST', `/products/${prod.body?._id}/orders`, { token: M, body: { quantity: 1, fulfilment: 'pickup', paymentMethod: 'cod' } });
  check('member places a COD delivery order', o1.status === 201 && o1.body?.order?.status === 'placed', o1.body);
  const oid1 = o1.body?.order?._id;
  const A = (id, partnerId) => call('POST', `/vendor/orders/${id}/assign`, { token: V, body: { partnerId } });
  check('pickup order can’t be assigned → 409 PICKUP_ORDER', code(await A(pick.body?.order?._id, p1.body?._id)) === 'PICKUP_ORDER');
  check('unknown partner → 404', (await A(oid1, '0123456789abcdef01234567')).status === 404);
  check('member can’t assign → 403', (await call('POST', `/vendor/orders/${oid1}/assign`, { token: M, body: { partnerId: p1.body?._id } })).status === 403);
  await call('PATCH', `${DP}/${p2.body?._id}`, { token: V, body: { status: 'disabled' } });
  check('disabled partner can’t be assigned → 409', code(await A(oid1, p2.body?._id)) === 'PARTNER_DISABLED');
  const as1 = await A(oid1, p1.body?._id);
  check('vendor assigns the partner; fee ₹40 snapshotted on the order', as1.status === 200 && as1.body?.delivery?.partner?._id === p1.body?._id && as1.body.delivery.feePaise === 4000, as1.body?.delivery);
  await call('PATCH', `${DP}/${p1.body?._id}`, { token: V, body: { feePaise: 9900 } });
  check('raising the fee later keeps ₹40 on the assigned order', (await call('GET', `/vendor/orders/${oid1}`, { token: V })).body?.delivery?.feePaise === 4000);
  check('member sees who is delivering (name, no fee)', await (async () => { const x = (await call('GET', `/product-orders/${oid1}`, { token: M })).body; return x?.delivery?.partner?.name === 'Raju Delivery' && x.delivery.feePaise === undefined; })());
  const dl = await call('GET', '/delivery/orders', { token: PT });
  check('partner sees the order: customer, address, ₹1,000 to collect, fee ₹40', dl.body?.items?.[0]?._id === oid1 && dl.body.items[0].address && dl.body.items[0].collectPaise === 100000 && dl.body.items[0].feePaise === 4000 && dl.body.items[0].customer?.name, dl.body?.items?.[0]);
  check('partner never sees vendor money (commission / earnings)', !/commission|yourEarnings|vendorTotal/i.test(JSON.stringify(dl.body)));
  check('partner can’t pick up before the shop packs → 409', (await call('POST', `/delivery/orders/${oid1}/status`, { token: PT, body: { status: 'shipped' } })).status === 409);
  for (const st of ['confirmed', 'packed']) await call('POST', `/vendor/orders/${oid1}/status`, { token: V, body: { status: st } });
  check('OTP before pick-up → 409', (await call('POST', `/delivery/orders/${oid1}/otp`, { token: PT })).status === 409);
  check('partner: picked up (shipped)', (await call('POST', `/delivery/orders/${oid1}/status`, { token: PT, body: { status: 'shipped' } })).body?.status === 'shipped');
  check('partner: out for delivery', (await call('POST', `/delivery/orders/${oid1}/status`, { token: PT, body: { status: 'out_for_delivery' } })).body?.status === 'out_for_delivery');
  const vDel = await call('POST', `/vendor/orders/${oid1}/status`, { token: V, body: { status: 'delivered' } });
  check('vendor can’t mark it delivered while a partner carries it → 409 PARTNER_ASSIGNED', vDel.status === 409 && code(vDel) === 'PARTNER_ASSIGNED', vDel.body);
  const otp = await call('POST', `/delivery/orders/${oid1}/otp`, { token: PT });
  const cMail = await mailedCode(mailFor(1));
  check('code emailed to the customer’s account email', otp.status === 200 && otp.body?.challengeId && /delivery code/.test(cMail.subject || '') && /^\d{6}$/.test(cMail.code || ''), { otp: otp.body, cMail });
  const wrongD = await call('POST', `/delivery/orders/${oid1}/deliver`, { token: PT, body: { challengeId: otp.body?.challengeId, code: cMail.code === '000000' ? '111111' : '000000' } });
  check('wrong customer code → 400 OTP_INCORRECT, still out for delivery', wrongD.status === 400 && code(wrongD) === 'OTP_INCORRECT' && (await call('GET', `/delivery/orders/${oid1}`, { token: PT })).body?.status === 'out_for_delivery', wrongD.body);
  const done = await call('POST', `/delivery/orders/${oid1}/deliver`, { token: PT, body: { challengeId: otp.body?.challengeId, code: cMail.code } });
  check('right code → delivered', done.status === 200 && done.body?.status === 'delivered' && !!done.body.deliveredAt, done.body);
  const vo = (await call('GET', `/vendor/orders/${oid1}`, { token: V })).body;
  check('COD settled once: paid in cash ₹1,000, settlement recorded', vo?.payment?.status === 'paid' && vo.payment.method === 'cash' && vo.settlement?.commissionPaise === 20000, vo?.payment);
  check('delivering again → 409', (await call('POST', `/delivery/orders/${oid1}/deliver`, { token: PT, body: { challengeId: otp.body?.challengeId, code: cMail.code } })).status === 409);
  const w1 = (await call('GET', '/delivery/wallet', { token: PT })).body;
  check('partner wallet: earned ₹40 from 1 delivery', w1?.wallet?.earnedPaise === 4000 && w1.wallet.deliveries === 1 && w1.items?.[0]?.feePaise === 4000, w1?.wallet);
  const WD = '/delivery/wallet/withdrawals';
  check('withdraw more than available → 400', (await call('POST', WD, { token: PT, body: { amountPaise: 4001, method: 'upi', upiId: 'raju@okaxis' } })).status === 400);
  const wr = await call('POST', WD, { token: PT, body: { amountPaise: 4000, method: 'bank', accountHolder: 'Raju', accountNumber: '123456789012', ifsc: 'sbin0001234' } });
  check('partner requests ₹40 to a bank account → 201, number masked', wr.status === 201 && wr.body?.payTo?.accountLast4 === '9012' && !JSON.stringify(wr.body).includes('123456789012'), wr.body);
  check('second open request → 409 WITHDRAWAL_OPEN', code(await call('POST', WD, { token: PT, body: { amountPaise: 100, method: 'upi', upiId: 'raju@okaxis' } })) === 'WITHDRAWAL_OPEN');
  const vp = await call('GET', '/vendor/delivery-payouts?status=requested', { token: V });
  check('the request goes to the vendor, with the full account number to pay', vp.body?.items?.[0]?.payTo?.accountNumber === '123456789012' && vp.body.items[0].partner?.name === 'Raju Delivery', vp.body?.items?.[0]);
  const other = await register(5, `Other vendor ${RUN}`, 'vendor');
  check('another vendor sees nothing and can’t decide it', (await call('GET', '/vendor/delivery-payouts', { token: other.body?.accessToken })).body?.items?.length === 0 && (await call('POST', `/vendor/delivery-payouts/${wr.body?._id}/decision`, { token: other.body?.accessToken, body: { decision: 'paid', reference: 'UTR1' } })).status === 409);
  check('paid without a reference → 400', (await call('POST', `/vendor/delivery-payouts/${wr.body?._id}/decision`, { token: V, body: { decision: 'paid' } })).status === 400);
  check('vendor marks it paid with the UTR', (await call('POST', `/vendor/delivery-payouts/${wr.body?._id}/decision`, { token: V, body: { decision: 'paid', reference: 'UTR998877' } })).body?.status === 'paid');
  check('deciding twice → 409', (await call('POST', `/vendor/delivery-payouts/${wr.body?._id}/decision`, { token: V, body: { decision: 'rejected', note: 'x' } })).status === 409);
  const w2 = (await call('GET', '/delivery/wallet', { token: PT })).body;
  check('partner wallet after payout: balance ₹0, paid out ₹40, request shows paid', w2?.wallet?.balancePaise === 0 && w2.wallet.paidOutPaise === 4000 && w2.withdrawals?.[0]?.reference === 'UTR998877', w2?.wallet);
  check('another vendor can’t edit this partner → 404', (await call('PATCH', `${DP}/${p1.body?._id}`, { token: other.body?.accessToken, body: { name: 'Hijack' } })).status === 404);
  await call('POST', `${DP}/${p1.body?._id}/password`, { token: V, body: { password: 'Changed2026ok' } });
  check('vendor sets a new partner password → old session signed out', (await call('GET', '/delivery/me', { token: PT })).status === 401);
  await call('PATCH', `${DP}/${p1.body?._id}`, { token: V, body: { status: 'disabled' } });
  check('disabled partner can’t sign in', (await call('POST', '/auth/resident/login', { body: { email: pBody.email, password: 'Changed2026ok' } })).status === 401);

  // ================================================================ gate staff
  head('Gate staff sign in with the email code too');
  const repEmail = `otp.rep.${RUN}@check.local`;
  const reg = await call('POST', '/public/society-registrations', { body: { societyName: `Otp Residency ${RUN}`, addressLine: 'A Wing, Baner Road', city: 'Pune', state: 'Maharashtra', pincode: '411045', phone: '2025556789', email: `office.${RUN}@check.local`, representative: { name: 'Meera Joshi', phone: phoneFor(50), email: repEmail }, documents: [], submit: true } });
  const q = await call('GET', `/platform/society-registrations?q=${reg.body?.referenceCode}`, { token: T });
  await call('POST', `/platform/society-registrations/${q.body?.items?.[0]?._id}/approve`, { token: T, body: {} });
  await call('POST', '/public/society-registrations/activate', { body: { referenceCode: reg.body?.referenceCode, accessKey: reg.body?.accessKey, password: PASSWORD } });
  const SA = (await call('POST', '/auth/admin/login', { body: { email: repEmail, password: PASSWORD } })).body?.accessToken;
  const gEmail2 = `gate.${RUN}@check.local`;
  const gm = await call('POST', '/society/gatemen', { token: SA, body: { name: 'Ramesh Gate', email: gEmail2, password: PASSWORD } });
  check('society admin creates a gateman', gm.status === 201, gm.body);
  const gl = await otpLogin(gEmail2, PASSWORD, undefined, '/auth/gate/login');
  check('gate sign-in → 202 code, then a gate session with the society', gl.r1?.status === 202 && gl.r2?.status === 200 && !!gl.r2.body?.gate?.society?._id, gl.r2?.body || gl.r1?.body);
  check('the gate session reaches /gate', (await call('GET', '/gate/me', { token: gl.token })).status === 200);
  // Older app (build 14) sends code + password together: still accepted.
  head('Forgot password: older app body');
  const fOld = await call('POST', '/auth/password/forgot', { body: { email: mailFor(1) } });
  const fOldMail = await mailedCode(mailFor(1));
  const oldReset = await call('POST', '/auth/password/reset-otp', { body: { challengeId: fOld.body?.challengeId, code: fOldMail.code, password: 'NewPass2026old' } });
  check('build 14 body { challengeId, code, password } still resets', fOld.status === 200 && oldReset.status === 200 && oldReset.body?.ok === true, oldReset.body || fOld.body);
} catch (err) {
  check(`script error: ${err.message}`, false);
}

console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) {
  console.log(failed.map((f) => `  ✗ ${f}`).join('\n'));
  process.exit(1);
}
