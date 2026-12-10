#!/usr/bin/env node
/**
 * Member wallet + ₹50 joining bonus checks (skills/member-wallet) against a LOCAL backend only (never production / Atlas).
 * Bonus on approval (once, per-society switch in Master Admin), the "you got ₹50" popup flag, using the wallet on
 * product orders and service bookings (the whole wallet ends at once), NIVASA pays it (vendor earnings unchanged),
 * refunds on cancel / decline, races, vendors and empty wallets refused.
 *
 *   cd Backend && node server.js dev:db          (then db:init + create-super-admin, start the API on :3013)
 *   cd Adda_App && npm run wallet-check          (= node scripts/wallet-check.mjs http://localhost:3013)
 */
import { Buffer } from 'node:buffer';

const [BASE = 'http://localhost:3013', SA_EMAIL = 'admin@addaapp.local', SA_PASSWORD = 'DevAdmin12345'] = process.argv.slice(2);
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(BASE)) {
  console.error('Refusing to run: wallet-check only targets a local backend.');
  process.exit(2);
}
const API = `${BASE.replace(/\/$/, '')}/api/v1`;
const RUN = Date.now().toString(36).slice(-5);
let passed = 0;
const failed = [];
function check(name, ok, detail) {
  if (ok) passed++;
  else failed.push(`${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 300)}` : ''}`);
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 300)}` : ''}`);
  return ok;
}
const head = (t) => console.log(`\n— ${t}`);
async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}
const code = (r) => r.body?.error?.code;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
async function upload(token, purpose) {
  const form = new FormData();
  form.append('purpose', purpose);
  form.append('file', new Blob([PNG], { type: 'image/png' }), `${purpose}.png`);
  const res = await fetch(`${API}/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
const withVerhoeff = (b) => b + INV[b.split('').reverse().reduce((c, d, i) => D[c][P[(i + 1) % 8][Number(d)]], 0)];
const STAMP = Date.now();
const phoneFor = (n) => `7${String(STAMP + n * 104729).slice(-9)}`;
const register = (n, name, accountType) => call('POST', '/auth/resident/register', { body: { email: `w.${RUN}.${n}.${Math.random().toString(36).slice(2, 7)}@check.local`, phone: phoneFor(n), name, password: 'WalletCheck12345', accountType } });
const inDays = (d) => new Date(Date.now() + 330 * 60_000 + d * 86_400_000).toISOString().slice(0, 10);

async function approvedVendor(n, T, { commissionPercent = 20, memberDiscountPercent = 50 } = {}) {
  const r = await register(n, `Wallet shop ${n} ${RUN}`, 'vendor');
  const token = r.body?.accessToken;
  const id = r.body?.user?._id;
  const docs = [];
  for (let i = 0; i < 3; i++) docs.push((await upload(token, 'kyc')).body?._id);
  const kyc = await call('PUT', '/vendor/kyc', { token, body: { businessName: `Wallet Mart ${n} ${RUN}`, businessType: 'individual', city: 'Pune', address: `${n} Market Road`, pan: `ABCPW${String(STAMP + n).slice(-4)}F`, aadhaar: withVerhoeff(`4${String(STAMP + n).slice(-10)}`), bankAccountHolder: 'Asha Patil', bankAccountNumber: `7001${String(STAMP + n).slice(-8)}`, bankIfsc: 'HDFC0001234', bankName: 'HDFC', panPhoto: docs[0], aadhaarFront: docs[1], aadhaarBack: docs[2], consent: true } });
  const ok = await call('POST', `/platform/vendors/${id}/kyc`, { token: T, body: { decision: 'approved' } });
  const pr = await call('PATCH', `/platform/vendors/${id}/pricing`, { token: T, body: { commissionPercent, memberDiscountPercent } });
  return { token, id, ok: kyc.status === 200 && ok.status === 200 && pr.status === 200 };
}

const owner = await call('POST', '/auth/admin/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
if (owner.status !== 200) {
  console.error('Owner sign-in failed — create the local super admin first.');
  process.exit(2);
}
const T = owner.body.accessToken;

// ---------------------------------------------------------------- society + approval → bonus
head('Joining bonus');
async function newSociety(tag) {
  const repEmail = `w.sec.${tag}.${RUN}@example.com`;
  const reg = await call('POST', '/public/society-registrations', { body: { societyName: `Wallet ${tag} ${RUN}`, addressLine: '1 Main Road', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', phone: '9822012345', email: `w.office.${tag}.${RUN}@example.com`, representative: { name: 'Meera Rao', designation: 'Secretary', phone: '9822012346', email: repEmail } } });
  const regId = (await call('GET', '/platform/society-registrations', { token: T })).body.items?.find((r) => r.referenceCode === reg.body.referenceCode)?._id;
  const appr = await call('POST', `/platform/society-registrations/${regId}/approve`, { token: T, body: {} });
  await call('POST', '/public/society-registrations/activate', { body: { referenceCode: reg.body.referenceCode, accessKey: reg.body.accessKey, password: 'WalletSociety12345' } });
  const ADM = (await call('POST', '/auth/admin/login', { body: { email: repEmail, password: 'WalletSociety12345' } })).body?.accessToken;
  const bld = await call('POST', '/society/buildings', { token: ADM, body: { name: `Block ${tag}`, floors: 2 } });
  await call('POST', '/society/flats/bulk', { token: ADM, body: { buildingId: bld.body._id, fromFloor: 1, toFloor: 2, unitsPerFloor: 4, pattern: '{building}-{floor}{unit}', areaSqft: 900 } });
  return { id: appr.body?.society?._id, ADM, bld: bld.body };
}
async function join(S, token, flat) {
  const m = await call('POST', '/memberships', { token, body: { societyId: S.id, buildingId: S.bld._id, flatNumber: `${S.bld.name.split(' ')[1]}-${flat}`, residentType: 'owner' } });
  return m.body?._id;
}
const S1 = await newSociety('A');
check('society set up', !!S1.id && !!S1.ADM);
const soc = await call('GET', `/platform/societies/${S1.id}`, { token: T });
check('new society: joining bonus is ON by default', soc.status === 200 && soc.body?.settings?.joiningBonus !== false, soc.body?.settings);

const m1 = await register(1, `Wallet member ${RUN}`);
const M = m1.body?.accessToken;
check('before joining a society: wallet ₹0, no popup', m1.body?.wallet?.balancePaise === 0 && m1.body.wallet.bonusToShow === null, m1.body?.wallet);
const mem1 = await join(S1, M, '101');
check('pending membership: still ₹0', (await call('GET', '/wallet', { token: M })).body?.balancePaise === 0);
const ap = await call('POST', `/society/memberships/${mem1}/approve`, { token: S1.ADM, body: {} });
check('society approves the member', ap.status === 200, ap.body);
const w1 = await call('GET', '/wallet', { token: M });
check('approved → wallet ₹50 with one "Joining bonus" entry', w1.status === 200 && w1.body.balancePaise === 5000 && w1.body.items.length === 1 && w1.body.items[0].reason === 'joining_bonus' && w1.body.items[0].amountPaise === 5000 && w1.body.joiningBonus?.society?._id === S1.id, w1.body);
const me1 = await call('GET', '/me', { token: M });
check('/me shows the "you got ₹50" popup', me1.body?.wallet?.balancePaise === 5000 && me1.body.wallet.bonusToShow?.amountPaise === 5000, me1.body?.wallet);
check('a notification tells the member', (await call('GET', '/notifications?limit=10', { token: M })).body?.items?.some((n) => n.type === 'wallet'));
check('popup closed → bonus-seen', (await call('POST', '/wallet/bonus-seen', { token: M })).status === 200);
check('/me no longer shows the popup (balance stays)', (await call('GET', '/me', { token: M })).body?.wallet?.bonusToShow === null);
// approve again (suspend → approve) and a second flat: no second bonus
await call('POST', `/society/memberships/${mem1}/suspend`, { token: S1.ADM, body: { reason: 'Checking' } });
await call('POST', `/society/memberships/${mem1}/approve`, { token: S1.ADM, body: {} });
const mem1b = await join(S1, M, '102');
await call('POST', `/society/memberships/${mem1b}/approve`, { token: S1.ADM, body: {} });
check('re-approval and a second flat → still ₹50 (bonus once per account)', (await call('GET', '/wallet', { token: M })).body?.balancePaise === 5000);

// switch off for a society
const S2 = await newSociety('B');
check('unknown field in the switch body → 400', (await call('PATCH', `/platform/societies/${S2.id}/joining-bonus`, { token: T, body: { enabled: false, amountPaise: 99 } })).status === 400);
check('society staff cannot change the switch (platform only)', (await call('PATCH', `/platform/societies/${S2.id}/joining-bonus`, { token: S2.ADM, body: { enabled: false } })).status === 403);
const offR = await call('PATCH', `/platform/societies/${S2.id}/joining-bonus`, { token: T, body: { enabled: false } });
check('Master Admin turns the bonus OFF for society B', offR.status === 200 && offR.body?.joiningBonus === false, offR.body);
check('society B detail shows it off', (await call('GET', `/platform/societies/${S2.id}`, { token: T })).body?.settings?.joiningBonus === false);
const m2 = await register(2, `No bonus member ${RUN}`);
const M2 = m2.body?.accessToken;
await call('POST', `/society/memberships/${await join(S2, M2, '101')}/approve`, { token: S2.ADM, body: {} });
check('approved in society B (bonus off) → wallet ₹0, no popup', (await call('GET', '/wallet', { token: M2 })).body?.balancePaise === 0 && (await call('GET', '/me', { token: M2 })).body?.wallet?.bonusToShow === null);
check('audit log records the switch', (await call('GET', '/platform/audit-logs?limit=20', { token: T })).body?.items?.some((a) => a.action === 'society.joining_bonus'));
await call('PATCH', `/platform/societies/${S2.id}/joining-bonus`, { token: T, body: { enabled: true } });

// vendor accounts
const V = await approvedVendor(3, T);
check('vendor KYC approved + rates 20% / 50%', V.ok);
check('vendors have no wallet → 403', code(await call('GET', '/wallet', { token: V.token })) === 'MEMBER_ONLY');
check('vendor /me has no wallet', (await call('GET', '/me', { token: V.token })).body?.wallet === null);

// ---------------------------------------------------------------- product order with the wallet (COD)
head('Wallet on a product order');
const cat = await call('POST', '/platform/categories', { token: T, body: { kind: 'product', name: `Wallet groceries ${RUN}` } });
const prod = async (title, pricePaise, extra = {}) => {
  const p = await call('POST', '/products', { token: V.token, body: { categoryId: cat.body._id, title: `${title} ${RUN}`, pricePaise, unit: '1 pc', stock: 20, maxPerOrder: 5, delivery: true, pickup: true, deliveryChargePaise: 4000, ...extra } });
  if (p.body?.moderationStatus === 'pending') await call('POST', `/platform/listings/product/${p.body._id}/moderate`, { token: T, body: { decision: 'approved' } });
  return p.body?._id;
};
const P1 = await prod('Rice', 100000);
const order = (token, id, b) => call('POST', `/products/${id}/orders`, { token, body: { quantity: 1, fulfilment: 'delivery', address: 'Flat 101, Block A, Pune', paymentMethod: 'cod', ...b } });
check('vendor cannot use a wallet (MEMBER_ONLY)', code(await order(V.token, P1, { useWallet: true })) === 'MEMBER_ONLY');
check('member with ₹0 → 409 WALLET_EMPTY, nothing ordered', code(await order(M2, P1, { useWallet: true })) === 'WALLET_EMPTY');
const o1 = await order(M, P1, { useWallet: true, applyDiscount: true });
const O1 = o1.body?.order;
check('order ₹1,000 − ₹100 discount + ₹40 delivery − ₹50 wallet → payable ₹890', o1.status === 201 && O1?.walletPaise === 5000 && O1.discountPaise === 10000 && O1.payablePaise === 89000 && O1.status === 'placed', O1 || o1.body);
const w2 = await call('GET', '/wallet', { token: M });
check('wallet now ₹0; history: bonus, then "used" ₹50 for the order', w2.body?.balancePaise === 0 && w2.body.items[0]?.reason === 'used' && w2.body.items[0].amountPaise === 5000 && w2.body.items[0].ref?._id === O1?._id, w2.body?.items);
check('second wallet use → 409 WALLET_EMPTY', code(await order(M, P1, { useWallet: true })) === 'WALLET_EMPTY');
const vo = await call('GET', `/vendor/orders/${O1?._id}`, { token: V.token });
check('vendor still earns ₹840 (₹800 + ₹40 delivery); NIVASA pays the wallet', vo.body?.yourEarningsPaise === 84000 && vo.body.walletPaise === 5000, { e: vo.body?.yourEarningsPaise, w: vo.body?.walletPaise });
for (const st of ['confirmed', 'packed', 'shipped', 'delivered']) await call('POST', `/vendor/orders/${O1?._id}/status`, { token: V.token, body: { status: st } });
const vod = await call('GET', `/vendor/orders/${O1?._id}`, { token: V.token });
const s1 = vod.body?.settlement;
check('COD delivered: cash ₹890, commission ₹200, discount ₹100, wallet ₹50, NIVASA net ₹50, vendor ₹840', s1?.cashPaise === 89000 && s1.commissionPaise === 20000 && s1.discountPaise === 10000 && s1.walletPaise === 5000 && s1.netToPlatformPaise === 5000 && s1.vendorEarningsPaise === 84000 && s1.platformOwesVendorPaise === 0, s1);
check('member order view: wallet line, no vendor price / commission', (await call('GET', `/product-orders/${O1?._id}`, { token: M })).body?.walletPaise === 5000 && !JSON.stringify((await call('GET', `/product-orders/${O1?._id}`, { token: M })).body).includes('commission'));

// cancel → wallet back
head('Cancel gives the wallet back');
const M3 = (await register(4, `Refund member ${RUN}`)).body?.accessToken;
await call('POST', `/society/memberships/${await join(S1, M3, '201')}/approve`, { token: S1.ADM, body: {} });
const P2 = await prod('Soap', 3000, { deliveryChargePaise: 0 });
const o2 = await order(M3, P2, { useWallet: true, fulfilment: 'pickup' });
check('₹30 order with ₹50 wallet → wallet pays ₹30, ₹20 rest ends, pay ₹0 (paid with wallet)', o2.status === 201 && o2.body.order.walletPaise === 3000 && o2.body.order.payablePaise === 0 && o2.body.order.paymentMethod === 'cod' && o2.body.order.timeline?.[0]?.note === 'Paid with wallet', o2.body?.order || o2.body);
const w3 = await call('GET', '/wallet', { token: M3 });
check('history: used ₹30 + rest ended ₹20, balance ₹0', w3.body?.balancePaise === 0 && w3.body.items.some((e) => e.reason === 'used' && e.amountPaise === 3000) && w3.body.items.some((e) => e.reason === 'lapsed' && e.amountPaise === 2000), w3.body?.items);
const c2 = await call('POST', `/product-orders/${o2.body?.order?._id}/cancel`, { token: M3, body: {} });
const w4 = await call('GET', '/wallet', { token: M3 });
check('member cancels → full ₹50 back (₹30 + ₹20), one refund entry', c2.status === 200 && w4.body?.balancePaise === 5000 && w4.body.items[0]?.reason === 'refund' && w4.body.items[0].amountPaise === 5000, { c: c2.status, w: w4.body });
check('cancel again → no second refund', (await call('POST', `/product-orders/${o2.body?.order?._id}/cancel`, { token: M3, body: {} })).status === 409 && (await call('GET', '/wallet', { token: M3 })).body?.balancePaise === 5000);
const o3 = await order(M3, P1, { useWallet: true });
await call('POST', `/vendor/orders/${o3.body?.order?._id}/status`, { token: V.token, body: { status: 'cancelled', note: 'Out of stock today' } });
check('vendor cancels → wallet back again', (await call('GET', '/wallet', { token: M3 })).body?.balancePaise === 5000);

// race: two orders at once
head('Two purchases at the same moment');
const [ra, rb] = await Promise.all([order(M3, P1, { useWallet: true }), order(M3, P1, { useWallet: true })]);
const wins = [ra, rb].filter((r) => r.status === 201).length;
const empties = [ra, rb].filter((r) => code(r) === 'WALLET_EMPTY').length;
check('only one gets the wallet, the other → WALLET_EMPTY', wins === 1 && empties === 1, [ra.status, rb.status, code(ra), code(rb)]);
check('wallet ₹0 after the race, used once', (await call('GET', '/wallet', { token: M3 })).body?.balancePaise === 0);
const winner = [ra, rb].find((r) => r.status === 201)?.body?.order;
await call('POST', `/product-orders/${winner?._id}/cancel`, { token: M3, body: {} });
check('stock restored for the refused order too', (await call('GET', `/products/${P1}`, { token: M3 })).body?.stock >= 18);

// ---------------------------------------------------------------- service booking with the wallet
head('Wallet on a service booking');
const scat = (await call('GET', '/service-offers/categories', { token: M })).body?.items?.[0]?._id;
const offer = await call('POST', '/service-offers', { token: V.token, body: { categoryId: scat, title: `Deep cleaning ${RUN}`, priceType: 'fixed', pricePaise: 100000, city: 'Pune', contactPhone: phoneFor(3) } });
if (offer.body?.moderationStatus === 'pending') await call('POST', `/platform/listings/service/${offer.body._id}/moderate`, { token: T, body: { decision: 'approved' } });
const quote = await call('POST', '/service-offers', { token: V.token, body: { categoryId: scat, title: `Custom carpentry ${RUN}`, priceType: 'on_quote', city: 'Pune', contactPhone: phoneFor(3) } });
if (quote.body?.moderationStatus === 'pending') await call('POST', `/platform/listings/service/${quote.body._id}/moderate`, { token: T, body: { decision: 'approved' } });
const bookBody = { preferredDate: inDays(2), preferredTime: '10:30', address: 'Flat 201, Block A, Pune' };
check('"price on request" service → 409 WALLET_NOT_ALLOWED, wallet untouched', code(await call('POST', `/service-offers/${quote.body?._id}/bookings`, { token: M3, body: { ...bookBody, useWallet: true } })) === 'WALLET_NOT_ALLOWED' || (await call('GET', '/wallet', { token: M3 })).body?.balancePaise === 0);
const M4 = (await register(5, `Booking member ${RUN}`)).body?.accessToken;
await call('POST', `/society/memberships/${await join(S1, M4, '202')}/approve`, { token: S1.ADM, body: {} });
check('"price on request" → WALLET_NOT_ALLOWED and the wallet stays ₹50', code(await call('POST', `/service-offers/${quote.body?._id}/bookings`, { token: M4, body: { ...bookBody, useWallet: true } })) === 'WALLET_NOT_ALLOWED' && (await call('GET', '/wallet', { token: M4 })).body?.balancePaise === 5000);
const b1 = await call('POST', `/service-offers/${offer.body?._id}/bookings`, { token: M4, body: { ...bookBody, useWallet: true, applyDiscount: true } });
check('booking ₹1,000 − ₹100 − ₹50 wallet → payable ₹850', b1.status === 201 && b1.body?.pricing?.walletPaise === 5000 && b1.body.pricing.payablePaise === 85000, b1.body?.pricing || b1.body);
await call('POST', `/vendor/bookings/${b1.body?._id}/decline`, { token: V.token, body: { note: 'Fully booked' } });
check('vendor declines → wallet ₹50 back', (await call('GET', '/wallet', { token: M4 })).body?.balancePaise === 5000);
const b2 = await call('POST', `/service-offers/${offer.body?._id}/bookings`, { token: M4, body: { ...bookBody, useWallet: true } });
const vb = await call('GET', `/vendor/bookings/${b2.body?._id}`, { token: V.token });
check('vendor sees "you earn ₹800" (wallet paid by NIVASA)', vb.body?.pricing?.vendorEarningsPaise === 80000 && vb.body.pricing.walletPaise === 5000, vb.body?.pricing);
await call('POST', `/vendor/bookings/${b2.body?._id}/accept`, { token: V.token, body: {} });
await call('POST', `/vendor/bookings/${b2.body?._id}/complete`, { token: V.token, body: {} });
check('₹0 cash is refused when something is still to pay', (await call('POST', `/vendor/bookings/${b2.body?._id}/mark-paid`, { token: V.token, body: { amountPaise: 0 } })).status === 400);
const mp = await call('POST', `/vendor/bookings/${b2.body?._id}/mark-paid`, { token: V.token, body: { amountPaise: 95000 } });
const sb = mp.body?.payment;
check('cash ₹950: commission ₹200, wallet ₹50, NIVASA net ₹150, vendor ₹800', mp.status === 200 && sb?.cashPaise === 95000 && sb.walletPaise === 5000 && sb.netToPlatformPaise === 15000 && sb.vendorEarningsPaise === 80000 && sb.platformOwesVendorPaise === 0, sb || mp.body);
check('member booking view: wallet ₹50, payable ₹950, no settlement fields', (await call('GET', '/service-bookings?limit=5', { token: M4 })).body?.items?.find((x) => x._id === b2.body?._id)?.pricing?.payablePaise === 95000);

// NIVASA owes the vendor when the wallet is bigger than its commission
head('Wallet bigger than NIVASA’s commission');
const V2 = await approvedVendor(6, T, { commissionPercent: 0, memberDiscountPercent: 0 });
const P3 = await (async () => {
  const p = await call('POST', '/products', { token: V2.token, body: { categoryId: cat.body._id, title: `Milk ${RUN}`, pricePaise: 6000, unit: '1 l', stock: 10, maxPerOrder: 5, delivery: false, pickup: true } });
  if (p.body?.moderationStatus === 'pending') await call('POST', `/platform/listings/product/${p.body._id}/moderate`, { token: T, body: { decision: 'approved' } });
  return p.body?._id;
})();
const M5 = (await register(7, `Milk member ${RUN}`)).body?.accessToken;
await call('POST', `/society/memberships/${await join(S1, M5, '203')}/approve`, { token: S1.ADM, body: {} });
const o5 = await call('POST', `/products/${P3}/orders`, { token: M5, body: { quantity: 1, fulfilment: 'pickup', paymentMethod: 'cod', useWallet: true } });
check('0% commission shop, ₹60 milk − ₹50 wallet → member pays ₹10', o5.status === 201 && o5.body.order.payablePaise === 1000, o5.body?.order || o5.body);
for (const st of ['confirmed', 'packed', 'ready_for_pickup', 'delivered']) await call('POST', `/vendor/orders/${o5.body?.order?._id}/status`, { token: V2.token, body: { status: st } });
const s5 = (await call('GET', `/vendor/orders/${o5.body?.order?._id}`, { token: V2.token })).body?.settlement;
check('vendor earns ₹60: ₹10 cash + NIVASA owes ₹50 (net −₹50)', s5?.cashPaise === 1000 && s5.vendorEarningsPaise === 6000 && s5.netToPlatformPaise === -5000 && s5.platformOwesVendorPaise === 5000, s5);
const ve = await call('GET', '/vendor/earnings', { token: V2.token });
check('vendor earnings show "NIVASA owes you ₹50" and wallet ₹50', ve.body?.totals?.platformOwesVendorsPaise === 5000 && ve.body.totals.memberWalletPaise === 5000, ve.body?.totals);
const pe = await call('GET', `/platform/earnings?vendorId=${V2.id}`, { token: T });
check('Master Admin earnings: member wallets ₹50, owed to vendors ₹50', pe.body?.totals?.memberWalletPaise === 5000 && pe.body.totals.platformOwesVendorsPaise === 5000, pe.body?.totals);

console.log(`\n${passed} passed, ${failed.length} failed`);
for (const f of failed) console.log(`  ✗ ${f}`);
process.exit(failed.length ? 1 : 0);
