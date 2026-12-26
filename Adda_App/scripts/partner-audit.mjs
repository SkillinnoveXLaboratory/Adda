#!/usr/bin/env node
/**
 * Partner app UI audit (skills/platform-subadmins → Partner app) against a LOCAL backend + the web build (dist-web).
 *
 *   node scripts/partner-audit.mjs [--widths=360,390]
 *
 * 1. Owner creates two partners: FULL (every permission) and VIEW (view-only on a few areas).
 * 2. Serves dist-web (build it first: EXPO_PUBLIC_API_URL=http://127.0.0.1:3013 npx expo export --platform web --output-dir dist-web)
 * 3. Signs in through "Partner sign-in", opens every Partner screen and the first detail of each list, checks:
 *    page crash / error screen · horizontal overflow · control outside the screen · tap target under 24 px.
 *    VIEW partner: home shows only its areas; an area it can't view shows "No access"; no write buttons.
 * Screenshots → qa-screenshots/partner-<width>/<screen>.png (gitignored).
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { superAdminLogin } from './sa-login.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_ORIGIN = (process.env.API_BASE || 'http://127.0.0.1:3013').replace(/\/$/, '');
if (/skillinnovex\.in|mongodb\.net/.test(API_ORIGIN)) {
  console.error('Refusing to run against production.');
  process.exit(2);
}
const API = `${API_ORIGIN}/api/v1`;
const SA = { email: process.env.SA_EMAIL || 'admin@addaapp.local', password: process.env.SA_PASSWORD || 'DevAdmin12345' };
const PORT = Number(process.env.AUDIT_PORT || 8098);
const WEB = path.join(ROOT, 'dist-web');
const OUT = path.join(ROOT, 'qa-screenshots');
const WIDTHS = (process.argv.find((a) => a.startsWith('--widths='))?.split('=')[1] || '360,390').split(',').map(Number);
const RUN = Date.now().toString(36);
const PASSWORD = 'Partner2026check';

const failures = [];
const passes = [];
const fail = (w, s, m) => failures.push(`[${w}px] ${s}: ${m}`);
const ok = (w, s, cond, m) => (cond ? passes.push(`[${w}px] ${s}: ${m}`) : fail(w, s, m));

async function call(method, p, { token, body } = {}) {
  const res = await fetch(`${API}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json?.error || json)}`);
  return json;
}

const SCREENS = ['account', 'visits', 'visit/new', 'partner-visits', 'partner-visits/new', 'add-society', 'add-society/new', 'dashboard', 'my-earnings', 'security', 'applications', 'societies', 'members', 'accounts', 'vendors', 'vendors/new', 'service-bookings', 'orders', 'earnings', 'listings', 'ads', 'reports', 'payments', 'audit', 'categories', 'announcements', 'announcements/new', 'banners', 'banners/new', 'settings'];
// List screen → testID prefix of its first card (opens the detail), when the list has rows.
const DETAILS = { applications: 'partner-app-', societies: 'partner-society-', members: 'partner-member-' };

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json' };
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      let file = path.join(WEB, url);
      if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(PORT, () => resolve(srv));
  });
}

async function inspect(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out = { overflowX: document.documentElement.scrollWidth - vw, offscreen: [], tiny: [], errorScreen: /Something went wrong/.test(document.body.innerText) };
    const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
    for (const el of document.querySelectorAll('[role="button"],[role="tab"],[role="switch"],[role="checkbox"],a[href]')) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (!(r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.opacity !== '0')) continue;
      let inScroller = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth) {
          inScroller = true;
          break;
        }
      }
      if (!inScroller && (r.left < -1 || r.right > vw + 1)) out.offscreen.push(`${label(el)} (${Math.round(r.left)}→${Math.round(r.right)})`);
      // RN-web draws Switch at 40×20; on the phone it is the native switch inside a full-width row.
      if (el.getAttribute('role') !== 'switch' && el.tagName !== 'INPUT' && Math.min(r.width, r.height) < 24) out.tiny.push(`${label(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    return out;
  });
}

async function go(page, url) {
  await page.goto(`http://localhost:${PORT}${url}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="custom-splash"]', { state: 'detached', timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(600);
}

async function check(page, w, name, dir) {
  const r = await inspect(page);
  if (r.errorScreen) fail(w, name, 'error screen shown');
  if (r.overflowX > 1) fail(w, name, `horizontal overflow ${r.overflowX}px`);
  for (const o of r.offscreen) fail(w, name, `control outside the screen: ${o}`);
  for (const t of r.tiny) fail(w, name, `tap target under 24px: ${t}`);
  fs.mkdirSync(path.join(OUT, dir), { recursive: true });
  await page.screenshot({ path: path.join(OUT, dir, `${name.replace(/\//g, '_')}.png`), fullPage: true });
}

async function signIn(page, email) {
  await go(page, '/partner-login');
  const form = page.getByTestId('partner-login-form');
  await form.getByPlaceholder('you@company.in').fill(email);
  await form.getByPlaceholder('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in as partner' }).click();
  await page.getByTestId('partner-home').waitFor({ timeout: 15000 });
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const rnd = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

/** Partner fills "Add society" through the UI (plot hides buildings/floors), it lands in Applications; they can't approve it themselves. */
async function addSociety(page, w, dir, OT) {
  const name = `UI Partner Society ${w} ${RUN}`;
  try {
    await go(page, '/partner/add-society/new');
    const t = (id) => page.getByTestId(`partner-add-society-${id}`);
    await page.getByTestId('partner-add-society-submit').click();
    ok(w, 'add-society', /need attention/.test(await t('error-count').innerText().catch(() => '')), 'empty form shows field errors');
    ok(w, 'add-society', /Add at least one photo of the society/.test(await page.innerText('body')), 'no society photo → error in place');
    await t('name').fill(name);
    await t('type').getByText('Plot', { exact: true }).click();
    ok(w, 'add-society', !(await t('buildings').isVisible().catch(() => false)), 'Plot hides buildings / floors');
    await t('type').getByText('Building', { exact: true }).click();
    await t('registration').getByText('Registered', { exact: true }).click();
    await t('units').fill('40');
    await t('buildings').fill('2');
    await t('floors').fill('10');
    await t('promoter-name').fill('Rohan Patil');
    await t('promoter-phone').fill(rnd());
    await t('builder-name').fill('Shree Developers');
    await t('address').fill('12 MG Road, Kothrud');
    await t('city').fill('Pune');
    await t('state').fill('Maharashtra');
    await t('pincode').fill('411038');
    await t('location').getByRole('button', { name: 'Use my current location' }).click();
    await page.getByTestId('partner-add-society-location-value').or(page.getByTestId('location-picker-value')).first().waitFor({ timeout: 10000 });
    await t('phone').fill(rnd());
    await t('email').fill(`office.${w}.${RUN}@society.local`);
    await t('same-as-promoter').getByRole('switch').first().click();
    await t('rep-email').fill(`sec.${w}.${RUN}@society.local`);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t('layout-plan-choose').click()]);
    await chooser.setFiles({ name: 'layout-plan.png', mimeType: 'image/png', buffer: PNG });
    await page.getByText('layout-plan.png').first().waitFor({ timeout: 10000 });
    for (const n of [0, 1]) {
      const [pc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t('photo-add').click()]);
      await pc.setFiles({ name: `gate-${n}.png`, mimeType: 'image/png', buffer: PNG });
      await t(`photo-${n}`).waitFor({ timeout: 10000 });
    }
    ok(w, 'add-society', /2\/4 photos/.test(await t('photos').innerText()), 'two society photos added (2/4)');
    await check(page, w, 'add-society-filled', dir);
    await t('submit').click();
    await page.waitForURL((u) => new URL(u).pathname === '/partner/add-society', { timeout: 15000 });
    await page.getByText(name).first().waitFor({ timeout: 8000 });
    ok(w, 'add-society', true, 'partner adds a society through the form → listed as submitted');
    await check(page, w, 'add-society-list', dir);
    const regs = await call('GET', `/platform/society-registrations?q=${encodeURIComponent(name)}`, { token: OT });
    const reg = regs.items?.find((r) => r.societyName === name);
    ok(w, 'add-society', reg?.source === 'platform' && reg?.propertyDetails?.totalFloors === 10 && reg?.layoutPlan && reg?.representative?.name === 'Rohan Patil', 'saved with property details, layout plan, admin = promoter');
    const regDet = reg ? await call('GET', `/platform/society-registrations/${reg._id}`, { token: OT }) : null;
    ok(w, 'add-society', regDet?.photos?.length === 2, 'saved with 2 society photos');
    if (reg) {
      await go(page, `/partner/applications/${reg._id}`);
      const body = await page.innerText('body');
      ok(w, 'add-society', /You added this society/.test(body) && !(await page.getByTestId('partner-app-approve').isVisible().catch(() => false)), 'own application: no Approve, explains why');
      ok(w, 'add-society', (await page.getByTestId('partner-application-photos').locator('img').count()) === 2, 'application shows the 2 photos');
      await check(page, w, 'add-society-own-application', dir);
      await call('POST', `/platform/society-registrations/${reg._id}/reject`, { token: OT, body: { reason: 'partner audit' } });
    }
  } catch (e) {
    fail(w, 'add-society', String(e.message).split('\n')[0].slice(0, 200));
    await check(page, w, 'add-society-failed', dir).catch(() => {});
  }
}

/**
 * Partner visits through the UI (skills/partner-visits): the owner assigns a visit ≈300 m from the browser's GPS →
 * home shows "1 visit to do" → My visits → open → "Use my current location" → distance hint → outcome required →
 * "Not interested" + note → Mark visited → report shown. Then "Log a visit" for an unplanned society.
 */
async function visitsFlow(page, w, dir, OT, full) {
  const name = `UI Reed Rose ${w} ${RUN}`;
  try {
    const v = await call('POST', '/platform/visits', { token: OT, body: { partnerId: full.id, societyName: name, address: 'Baner Road, Pune', location: { lat: 18.5717, lng: 73.7868, label: 'Reed Rose gate' }, instructions: 'Meet the secretary', dueDate: '2030-01-01' } });
    await go(page, '/partner');
    ok(w, 'visits', /1 visit to do/.test(await page.getByTestId('partner-home-visits').innerText()), 'home shows "1 visit to do"');
    await page.getByTestId('partner-home-my-visits').click();
    await page.getByTestId(`visit-card-${v._id}`).waitFor({ timeout: 10000 });
    await check(page, w, 'visits-list', dir);
    await page.getByTestId(`visit-card-${v._id}`).click();
    await page.getByTestId('visit-detail').waitFor({ timeout: 10000 });
    await page.getByTestId('visit-mark').click();
    await page.waitForTimeout(500);
    ok(w, 'visits', /Tap “Use my current location”/.test(await page.innerText('body')) && /Choose what happened/.test(await page.innerText('body')), 'Mark visited without location / outcome → errors in place');
    await page.getByTestId('visit-locate').click();
    await page.getByText(/from the planned spot/).first().waitFor({ timeout: 15000 });
    ok(w, 'visits', /You are 3\d\d m from the planned spot/.test(await page.innerText('body')), 'shows the distance to the planned spot (≈300 m)');
    await page.getByTestId('visit-outcome-not_interested').click();
    await page.getByTestId('visit-note').fill('He don’t have interest');
    await check(page, w, 'visit-report', dir);
    await page.getByTestId('visit-mark').click();
    await page.getByText('Your report').waitFor({ timeout: 15000 });
    await check(page, w, 'visit-done', dir);
    const saved = (await call('GET', `/platform/visits?q=${encodeURIComponent(name)}`, { token: OT })).items?.[0];
    ok(w, 'visits', saved?.status === 'visited' && saved.outcome === 'not_interested' && saved.note === 'He don’t have interest' && Math.abs(saved.distanceM - 300) < 20 && saved.visitLocation?.lat === 18.569, 'saved: visited, outcome, note, GPS spot, ≈300 m');

    await go(page, '/partner/visit/new');
    await page.getByTestId('visit-save').click();
    await page.waitForTimeout(400);
    ok(w, 'visits', /at least 2 characters/.test(await page.innerText('body')), 'Log a visit: empty form → errors');
    await page.getByTestId('visit-society').fill(`UI Green Park ${w} ${RUN}`);
    await page.getByTestId('visit-locate').click();
    await page.getByText('Update my location').waitFor({ timeout: 15000 });
    await page.getByTestId('visit-outcome-follow_up').click();
    await page.getByTestId('visit-save').click();
    await page.waitForURL((u) => new URL(u).pathname === '/partner/visits', { timeout: 15000 });
    const own = (await call('GET', `/platform/visits?q=${encodeURIComponent(`UI Green Park ${w}`)}`, { token: OT })).items?.[0];
    ok(w, 'visits', own?.source === 'self' && own.outcome === 'follow_up' && own.visitLocation, 'Log a visit saves an unplanned visit with the GPS spot');
    await go(page, '/partner/partner-visits');
    ok(w, 'visits', (await page.getByTestId(`visit-card-${v._id}`).isVisible().catch(() => false)), 'Partner visits (oversight) lists it');
    await check(page, w, 'partner-visits-list', dir);
  } catch (e) {
    fail(w, 'visits', String(e.message).split('\n')[0].slice(0, 200));
    await check(page, w, 'visits-failed', dir).catch(() => {});
  }
}

/** Society payout KYC (skills/society-payouts): partner with societies.manage enters PAN / Aadhaar / bank / documents. */
async function societyPayoutFlow(page, w, dir, OT) {
  try {
    const reg = await call('POST', '/public/society-registrations', { body: { societyName: `UI Payout Park ${w} ${RUN}`, addressLine: 'Baner Road', city: 'Pune', state: 'Maharashtra', pincode: '411045', phone: '2025556789', email: `pay.${w}.${RUN}@example.com`, representative: { name: 'Meera Joshi', phone: rnd(), email: `pay.sec.${w}.${RUN}@example.com` }, documents: [], submit: true } });
    const regs = await call('GET', `/platform/society-registrations?q=${reg.referenceCode}`, { token: OT });
    const sid = (await call('POST', `/platform/society-registrations/${regs.items[0]._id}/approve`, { token: OT, body: {} })).society._id;
    await go(page, `/partner/societies/${sid}`);
    const card = page.getByTestId('partner-society-payout');
    await card.waitFor({ timeout: 10000 });
    ok(w, 'society payout', /KYC not added/.test(await card.innerText()) && /0% commission/.test(await card.innerText()), 'society shows the payout card: KYC not added, 0% commission');
    await page.getByTestId('partner-society-payout-edit').click();
    await page.getByTestId('partner-society-kyc').waitFor({ timeout: 10000 });
    await page.getByTestId('partner-society-kyc-save').click();
    await page.waitForTimeout(400);
    ok(w, 'society payout', /Enter the society’s PAN/.test(await page.innerText('body')) && /Upload the society pan card/.test(await page.innerText('body')), 'empty form → errors in place');
    const t = (id) => page.getByTestId(`partner-society-kyc-${id}`);
    await t('pan').fill(`AACTU${String(Date.now()).slice(-4)}R`);
    await t('aadhaar').fill('234567890124');
    await t('holder').fill(`UI Payout Park ${w} CHS`);
    await t('account').fill('500200123456');
    await t('account-confirm').fill('500200123456');
    await t('ifsc').fill('HDFC0001234');
    await t('contactName').fill('Meera Joshi');
    await t('contactPhone').fill('9822012346');
    await t('contactEmail').fill('treasurer@example.com');
    for (const k of ['panPhoto', 'aadhaarFront', 'aadhaarBack']) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t(`doc-${k}-choose`).click()]);
      await chooser.setFiles({ name: `${k}.png`, mimeType: 'image/png', buffer: PNG });
      await t(`doc-${k}`).getByText(/uploaded|\.png/i).waitFor({ timeout: 10000 });
    }
    await check(page, w, 'society-payout-form', dir);
    await t('save').click();
    await page.waitForURL((u) => new URL(u).pathname === `/partner/societies/${sid}`, { timeout: 15000 });
    await card.waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    ok(w, 'society payout', /KYC saved/.test(await card.innerText()) && /••••••3456 · HDFC0001234/.test(await card.innerText()), 'saved → card shows KYC saved + masked bank account');
    await check(page, w, 'society-payout-card', dir);
    const k = await call('GET', `/platform/societies/${sid}/payout-kyc`, { token: OT });
    ok(w, 'society payout', k.kyc.status === 'submitted' && k.kyc.documents.panPhoto && k.kyc.contactPhone === '9822012346' && k.canSync === true, 'server has the KYC; only the owner can create the Cashfree account');
  } catch (e) {
    fail(w, 'society payout', String(e.message).split('\n')[0].slice(0, 200));
    await check(page, w, 'society-payout-failed', dir).catch(() => {});
  }
}

async function viewChecks(page, w, dir, view, errs) {
  await signIn(page, view.email);
  const tiles = await page.locator('[data-testid^="partner-tile-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  ok(w, 'view home', tiles.sort().join() === ['partner-tile-banners', 'partner-tile-listings', 'partner-tile-my-earnings', 'partner-tile-my-visits', 'partner-tile-security', 'partner-tile-vendors'].join(), `view partner tiles = ${tiles.join(', ')}`);
  await check(page, w, 'view-home', dir);
  const vtabs = await page.locator('[data-testid^="tab-"]').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('data-testid')));
  ok(w, 'view tabs', vtabs.join() === 'tab-index,tab-visits,tab-my-earnings,tab-account', `no Dashboard tab without dashboard.view (${vtabs.join(', ')})`);
  await go(page, '/partner/partner-visits');
  ok(w, 'view partner-visits', /No access/.test(await page.innerText('body')), 'Partner visits without visits.view → "No access"');
  await go(page, '/partner/visits');
  ok(w, 'view my-visits', (await page.getByTestId('partner-visits').isVisible().catch(() => false)) && (await page.getByTestId('visit-log').isVisible().catch(() => false)), 'every partner has My visits + "Log a visit"');
  await go(page, '/partner/audit');
  ok(w, 'view audit', /No access/.test(await page.innerText('body')), 'area without permission shows "No access"');
  await go(page, '/partner/vendors');
  ok(w, 'view vendors', !(await page.getByRole('button', { name: 'Add vendor', exact: true }).isVisible().catch(() => false)) && /View only/.test(await page.innerText('body')), 'view-only vendors: no "Add vendor", shows "View only"');
  await check(page, w, 'view-vendors', dir);
  await go(page, '/partner/banners');
  ok(w, 'view banners', !(await page.getByRole('button', { name: 'Save size', exact: true }).isVisible().catch(() => false)), 'view-only banners: no "Save size"');
  await check(page, w, 'view-banners', dir);
  await go(page, '/home');
  ok(w, 'guard', !/\/home$/.test(new URL(page.url()).pathname), `partner session can’t open member screens (at ${new URL(page.url()).pathname})`);
  for (const e of errs.splice(0)) fail(w, 'view partner', `page error: ${e}`);
}

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('dist-web missing — build it first (see header).');
  const owner = await superAdminLogin(API, SA.email, SA.password);
  if (owner.status !== 200) throw new Error(`Owner sign-in failed (${owner.status})`);
  const OT = owner.body.accessToken;
  const { catalogue } = await call('GET', '/platform/subadmins', { token: OT });
  const all = catalogue.flatMap((c) => (c.viewOnly ? [`${c.area}.view`] : [`${c.area}.view`, `${c.area}.manage`]));
  const full = { email: `partner.full.${RUN}@nivasa.local`, permissions: all };
  const view = { email: `partner.view.${RUN}@nivasa.local`, permissions: ['vendors.view', 'listings.view', 'banners.view'] };
  for (const p of [full, view]) p.id = (await call('POST', '/platform/subadmins', { token: OT, body: { name: p === full ? 'Audit Partner' : 'View Partner', email: p.email, password: PASSWORD, permissions: p.permissions } }))?._id;

  const srv = await serve();
  const browser = await chromium.launch();
  try {
    for (const w of WIDTHS) {
      const dir = `partner-${w}`;
      const ctx = await browser.newContext({ viewport: { width: w, height: 780 }, deviceScaleFactor: 1, geolocation: { latitude: 18.569, longitude: 73.7868 }, permissions: ['geolocation'] });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));

      // Login screen shows the Partner sign-in link.
      await go(page, '/login');
      ok(w, 'login', await page.getByText('Partner sign-in').isVisible(), 'login shows "Partner sign-in"');
      await check(page, w, 'login', dir);

      await signIn(page, full.email);
      ok(w, 'home', (await page.locator('[data-testid^="partner-tile-"]').count()) >= 20, 'full partner sees every area tile');
      const tabsShown = await page.locator('[data-testid^="tab-"]').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('data-testid')));
      ok(w, 'tabs', tabsShown.join() === 'tab-index,tab-visits,tab-dashboard,tab-my-earnings,tab-account', `bottom bar = ${tabsShown.join(', ')}`);
      await page.getByTestId('tab-account').click();
      await page.getByTestId('partner-account').waitFor({ timeout: 8000 });
      ok(w, 'tabs', true, 'Account tab opens');
      await page.getByTestId('tab-index').click();
      await page.getByTestId('partner-home').waitFor({ timeout: 8000 });
      await check(page, w, 'home', dir);
      for (const s of SCREENS) {
        await go(page, `/partner/${s}`);
        if (/No access/.test(await page.innerText('body'))) fail(w, s, 'full partner got "No access"');
        await check(page, w, s, dir);
        const prefix = DETAILS[s];
        if (prefix) {
          const first = page.locator(`[data-testid^="${prefix}"]`).first();
          if (await first.isVisible().catch(() => false)) {
            await first.click();
            await page.waitForTimeout(1200);
            await check(page, w, `${s}-detail`, dir);
          }
        }
      }
      // Detail screens opened by id (lists may start on an empty tab): an approved vendor and a product order.
      const anyVendor = (await call('GET', '/platform/vendors?kycStatus=approved&limit=1', { token: OT })).items?.[0];
      if (anyVendor) {
        await go(page, `/partner/vendors/${anyVendor._id}`);
        ok(w, 'vendor detail', !/No access|Something went wrong/.test(await page.innerText('body')), 'vendor detail opens by user id');
        await check(page, w, 'vendors-detail', dir);
      } else fail(w, 'vendor detail', 'no approved vendor to open (run ui-audit first to seed)');
      await addSociety(page, w, dir, OT);
      await visitsFlow(page, w, dir, OT, full);
      await societyPayoutFlow(page, w, dir, OT);
      for (const e of errs.splice(0)) fail(w, 'full partner', `page error: ${e}`);

      // The view-only partner, in a fresh browser (web sessions live in sessionStorage).
      await ctx.close();
      const ctx2 = await browser.newContext({ viewport: { width: w, height: 780 }, deviceScaleFactor: 1 });
      const page2 = await ctx2.newPage();
      page2.on('pageerror', (e) => errs.push(e.message));
      await viewChecks(page2, w, dir, view, errs);
      await ctx2.close();
    }
  } finally {
    await browser.close();
    srv.close();
    for (const p of [full, view]) {
      const list = await call('GET', '/platform/subadmins', { token: OT }).catch(() => ({ items: [] }));
      const row = list.items?.find((x) => x.email === p.email);
      if (row) await call('POST', `/platform/subadmins/${row._id}/status`, { token: OT, body: { status: 'disabled' } }).catch(() => {});
    }
  }
}

main()
  .catch((e) => failures.push(`crashed: ${e.stack}`))
  .finally(() => {
    for (const p of passes) console.log(`  \x1b[32m✔\x1b[0m ${p}`);
    for (const f of failures) console.log(`  \x1b[31m✘\x1b[0m ${f}`);
    console.log(`\npartner-audit: ${failures.length ? `${failures.length} problem(s)` : 'clean'} · screenshots in qa-screenshots/partner-<width>/`);
    process.exit(failures.length ? 1 : 0);
  });
