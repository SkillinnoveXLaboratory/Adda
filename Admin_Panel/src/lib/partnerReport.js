/**
 * Partner dashboard (owner only): range labels, table sorting and the downloadable Excel report built from
 * GET /platform/partner-insights?details=1 (optionally &partner=<id> for one partner). Pure helpers (unit-tested): the
 * workbook is plain sheet data for `write-excel-file`; the page only turns it into a file.
 */

export const RANGES = [
  ['today', 'Today'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['all', 'All time'],
  ['custom', 'Custom dates'],
];
export const rangeLabel = (key) => RANGES.find(([k]) => k === key)?.[1] || key;

export const OUTCOME_LABELS = { interested: 'Interested', not_interested: 'Not interested', follow_up: 'Follow up later', not_available: 'Nobody available', other: 'Other' };
export const OUTCOME_KEYS = Object.keys(OUTCOME_LABELS);

/** "Interested ÷ visited" as a whole percent, or null with no visits. */
export const interestRate = (visited, interested) => (visited > 0 ? Math.round((interested / visited) * 100) : null);

export const SORTS = [
  ['visited', 'Most visits'],
  ['today', 'Most visits today'],
  ['interested', 'Most interested'],
  ['open', 'Most open visits'],
  ['societies', 'Most societies added'],
  ['vendors', 'Most vendors added'],
  ['earned', 'Highest earnings'],
  ['name', 'Name A–Z'],
];
const SORT_KEY = {
  visited: (p) => p.visits.visited,
  today: (p) => p.visits.today,
  interested: (p) => p.visits.outcomes.interested,
  open: (p) => p.visits.open,
  societies: (p) => p.societies.added,
  vendors: (p) => p.vendors.added,
  earned: (p) => p.earnings.earnedPaise,
};

/** Search (name / email) + status filter + sort. Ties fall back to the name. */
export function filterPartners(rows = [], { q = '', status = 'all', sort = 'visited' } = {}) {
  const needle = q.trim().toLowerCase();
  const out = rows.filter((p) => (status === 'all' || (status === 'active' ? p.status === 'active' : p.status !== 'active')) && (!needle || `${p.name} ${p.email}`.toLowerCase().includes(needle)));
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
  if (sort === 'name' || !SORT_KEY[sort]) return out.sort(byName);
  return out.sort((a, b) => SORT_KEY[sort](b) - SORT_KEY[sort](a) || byName(a, b));
}

const rupees = (paise) => (Number.isFinite(paise) ? Math.round(paise) / 100 : 0);
/** ISO time → "2026-12-27 14:05" in India time. */
export function istStamp(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ');
}
/** ISO time → "27 Dec 2026, 2:05 PM" (India time) — easy to read in the report. */
export function niceTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}
/** "2026-12-27" → "27 Dec 2026". */
export function niceDay(d) {
  if (!d) return '';
  const t = new Date(`${d}T12:00:00+05:30`);
  return Number.isNaN(t.getTime()) ? String(d) : t.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
}
export function rangeText(r = {}) {
  if (r.key === 'all') return `All time (up to ${niceDay(r.to)})`;
  if (r.from === r.to) return r.key === 'today' ? `Today, ${niceDay(r.to)}` : niceDay(r.to);
  return `${niceDay(r.from)} to ${niceDay(r.to)}`;
}

/** Lead = a society the partner went to (visit marked visited). Registered = added with "Add society"; Confirmed = approved. */
export const leadCounts = (p) => ({
  leads: p.visits.visited,
  interested: p.visits.outcomes.interested,
  registered: p.societies.added,
  confirmed: p.societies.approved,
  waiting: p.societies.pending,
  rejected: p.societies.rejected,
});
export const REG_STATUS = { approved: 'Confirmed', rejected: 'Rejected', submitted: 'Waiting for approval', under_review: 'Waiting for approval', draft: 'Not sent yet' };
export const VISIT_STATUS = { visited: 'Visited', assigned: 'Planned (not visited yet)', cancelled: 'Cancelled' };
const mapsUrl = (lat, lng) => (Number.isFinite(lat) && Number.isFinite(lng) ? `https://www.google.com/maps?q=${lat},${lng}` : null);

// ---- Excel look: navy title, coloured header row, zebra rows, coloured result / status cells ----
const NAVY = '#1e2a4a';
const C = { head: '#2f4b8f', band: '#f3f6fb', line: '#d5dbe7', good: '#dcfce7', goodText: '#166534', bad: '#fee2e2', badText: '#991b1b', warn: '#fef3c7', warnText: '#92400e', info: '#e0f2fe', infoText: '#075985', grey: '#f1f5f9', greyText: '#475569' };
const TONE = {
  interested: [C.good, C.goodText], not_interested: [C.bad, C.badText], follow_up: [C.warn, C.warnText], not_available: [C.grey, C.greyText], other: [C.info, C.infoText],
  approved: [C.good, C.goodText], rejected: [C.bad, C.badText], submitted: [C.warn, C.warnText], under_review: [C.warn, C.warnText], draft: [C.grey, C.greyText],
  visited: [C.good, C.goodText], assigned: [C.info, C.infoText], cancelled: [C.grey, C.greyText],
};
const toned = (value, key, extra = {}) => (TONE[key] ? { value, backgroundColor: TONE[key][0], textColor: TONE[key][1], fontWeight: 'bold', align: 'center', ...extra } : { value, ...extra });
const titleRow = (text, span) => [{ value: text, fontSize: 16, fontWeight: 'bold', textColor: '#ffffff', backgroundColor: NAVY, height: 30, alignVertical: 'center', columnSpan: span }, ...Array(span - 1).fill(null)];
const subRow = (text, span) => [{ value: text, textColor: '#475569', fontStyle: 'italic', columnSpan: span, wrap: true }, ...Array(span - 1).fill(null)];
const headRow = (labels) => labels.map((h) => ({ value: h, fontWeight: 'bold', textColor: '#ffffff', backgroundColor: C.head, wrap: true, alignVertical: 'center', align: 'center', height: 48, borderColor: C.line }));
const cell = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? v : { value: v === undefined || v === '' ? null : v });
const bodyRows = (rows) => rows.map((r, i) => r.map((v) => ({ alignVertical: 'top', borderColor: C.line, ...(i % 2 ? { backgroundColor: C.band } : {}), ...cell(v) })));
const money = (paise) => ({ value: rupees(paise), format: '₹#,##0.00' });
const link = (lat, lng) => {
  const url = mapsUrl(lat, lng);
  return url ? { value: 'Open map', formula: `HYPERLINK("${url}","Open map")`, textColor: '#1d4ed8', textDecoration: { underline: true } } : null;
};
const latLng = (lat, lng) => (Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '');

/** A table sheet: title, sub line, coloured header, rows (zebra), optional bold total row; header stays on top. */
function tableSheet(name, title, sub, columns, rows, total) {
  const span = columns.length;
  const data = [titleRow(title, span), subRow(sub, span), headRow(columns.map((c) => c[0])), ...bodyRows(rows)];
  if (!rows.length) data.push([{ value: 'Nothing here for this period.', fontStyle: 'italic', textColor: '#64748b', columnSpan: span }, ...Array(span - 1).fill(null)]);
  if (total) data.push(total.map((v) => ({ fontWeight: 'bold', backgroundColor: '#e2e8f0', borderColor: C.line, ...cell(v) })));
  return { sheet: name, data, columns: columns.map((c) => ({ width: c[1] })), stickyRowsCount: 3, showGridLines: false };
}

const WORDS = [
  ['Lead', 'A society the partner went to and marked "visited" in the app.'],
  ['Interested', 'At the visit, the society said they are interested.'],
  ['Registered', 'The partner filled in "Add society" for this society.'],
  ['Confirmed', 'A registered society that the admin approved (it is now on NIVASA).'],
  ['Waiting', 'Registered, but the admin has not approved or rejected it yet.'],
  ['Planned visit', 'A visit the admin gave to the partner that is not done yet.'],
];

/** Summary sheet: big title, period, "what the words mean", then the numbers (or one partner's card). */
function summarySheet(data, one) {
  const s = data.summary || {};
  const label = (t) => ({ value: t, fontWeight: 'bold', textColor: '#334155', borderColor: C.line, backgroundColor: C.band });
  const num = (v, tone) => ({ value: v ?? 0, fontSize: 13, fontWeight: 'bold', align: 'right', borderColor: C.line, ...(tone ? { textColor: tone } : {}) });
  const rows = [
    titleRow(one ? `NIVASA partner report — ${one.name}` : 'NIVASA partner report — all partners', 3),
    subRow(`Period: ${rangeText(data.range)}   •   Made on ${niceTime(data.generatedAt)} (India time)   •   Fresh from the live system`, 3),
    [],
  ];
  const section = (t) => rows.push([{ value: t, fontSize: 13, fontWeight: 'bold', textColor: NAVY, columnSpan: 3, bottomBorderColor: NAVY, bottomBorderStyle: 'medium' }, null, null]);
  const add = (t, v, tone, hint) => rows.push([label(t), num(v, tone), { value: hint || null, textColor: '#64748b', wrap: true }]);
  if (one) {
    const c = leadCounts(one);
    section('Partner');
    rows.push([label('Name'), { value: one.name, fontWeight: 'bold', columnSpan: 2 }, null]);
    rows.push([label('Phone'), { value: one.phone || '—', columnSpan: 2 }, null]);
    rows.push([label('Email'), { value: one.email, columnSpan: 2 }, null]);
    rows.push([label('Account'), { value: one.status === 'active' ? 'Active' : 'Turned off', columnSpan: 2 }, null]);
    rows.push([label('Joined'), { value: niceTime(one.joinedAt), columnSpan: 2 }, null]);
    rows.push([label('Last sign-in'), { value: niceTime(one.lastLoginAt) || 'Never', columnSpan: 2 }, null]);
    rows.push([]);
    section('Numbers for this period');
    add('Total leads', c.leads, NAVY, 'Societies visited');
    add('Interested', c.interested, C.goodText);
    add('Registered', c.registered, null, 'Societies added with "Add society"');
    add('Confirmed', c.confirmed, C.goodText, 'Approved by the admin');
    add('Waiting for approval', c.waiting, C.warnText);
    add('Rejected', c.rejected, C.badText);
    add('Visits today', one.visits.today);
    add('Planned visits not done', one.visits.open, null, one.visits.overdue ? `${one.visits.overdue} are late` : 'None are late');
    add('Vendors added', one.vendors.added);
    rows.push([label('Money earned (all time)'), { ...money(one.earnings.earnedPaise), fontWeight: 'bold', align: 'right' }, { value: `₹${rupees(one.earnings.balancePaise).toFixed(2)} not paid out yet`, textColor: '#64748b' }]);
  } else {
    section('Numbers for this period');
    add('Partners', s.partners, NAVY, `${s.active ?? 0} active, ${s.disabled ?? 0} turned off`);
    add('Total leads', s.visited, NAVY, 'Societies visited by all partners');
    add('Interested', s.outcomes?.interested, C.goodText);
    add('Registered', s.societiesAdded, null, 'Societies added with "Add society"');
    add('Confirmed', s.societiesApproved, C.goodText, 'Approved by the admin');
    add('Visits today', s.visitsToday, null, `${s.partnersVisitingToday ?? 0} partners went out today`);
    add('Planned visits not done', s.open, null, s.overdue ? `${s.overdue} are late` : 'None are late');
    add('Vendors added', s.vendorsAdded);
    rows.push([label('Money earned by partners (all time)'), { ...money(s.earnedPaise), fontWeight: 'bold', align: 'right' }, null]);
  }
  rows.push([]);
  section('What the words mean');
  for (const [w, m] of WORDS) rows.push([label(w), { value: m, columnSpan: 2, wrap: true, textColor: '#334155' }, null]);
  rows.push([]);
  rows.push([{ value: one ? 'Next tabs: Leads, Registered societies, Planned visits.' : 'Next tabs: Partners, Leads, Registered societies, Planned visits.', fontStyle: 'italic', textColor: '#64748b', columnSpan: 3 }, null, null]);
  return { sheet: 'Summary', data: rows, columns: [{ width: 30 }, { width: 18 }, { width: 60 }], showGridLines: false };
}

export const PARTNER_COLUMNS = [
  ['#', 5, (p, i) => i + 1],
  ['Partner name', 24, (p) => ({ value: p.name, fontWeight: 'bold' })],
  ['Total leads', 10, (p) => ({ value: leadCounts(p).leads, fontWeight: 'bold', align: 'center' })],
  ['Confirmed', 11, (p) => ({ value: p.societies.approved, align: 'center', ...(p.societies.approved ? { textColor: C.goodText, fontWeight: 'bold' } : {}) })],
  ['Registered', 11, (p) => ({ value: p.societies.added, align: 'center' })],
  ['Waiting for approval', 11, (p) => ({ value: p.societies.pending, align: 'center' })],
  ['Rejected', 10, (p) => ({ value: p.societies.rejected, align: 'center' })],
  ['Interested', 10, (p) => ({ value: p.visits.outcomes.interested, align: 'center' })],
  ['Not interested', 11, (p) => ({ value: p.visits.outcomes.not_interested, align: 'center' })],
  ['Follow up later', 11, (p) => ({ value: p.visits.outcomes.follow_up, align: 'center' })],
  ['Nobody available', 11, (p) => ({ value: p.visits.outcomes.not_available, align: 'center' })],
  ['Other result', 9, (p) => ({ value: p.visits.outcomes.other, align: 'center' })],
  ['Interest %', 9, (p) => { const r = interestRate(p.visits.visited, p.visits.outcomes.interested); return r === null ? { value: '—', align: 'center', textColor: '#94a3b8' } : { value: r / 100, format: '0%', align: 'center' }; }],
  ['Visits today', 9, (p) => ({ value: p.visits.today, align: 'center' })],
  ['Planned visits not done', 11, (p) => ({ value: p.visits.open, align: 'center' })],
  ['Late planned visits', 10, (p) => ({ value: p.visits.overdue, align: 'center', ...(p.visits.overdue ? { textColor: C.badText, fontWeight: 'bold' } : {}) })],
  ['Last visit', 20, (p) => niceTime(p.visits.lastVisitAt)],
  ['Last society visited', 24, (p) => p.visits.lastSociety],
  ['Vendors added', 10, (p) => ({ value: p.vendors.added, align: 'center' })],
  ['Earned (all time)', 14, (p) => money(p.earnings.earnedPaise)],
  ['Not paid out yet', 14, (p) => money(p.earnings.balancePaise)],
  ['Phone', 14, (p) => p.phone],
  ['Email', 30, (p) => p.email],
  ['Account', 10, (p) => toned(p.status === 'active' ? 'Active' : 'Turned off', p.status === 'active' ? 'approved' : 'draft')],
  ['Last sign-in', 20, (p) => niceTime(p.lastLoginAt)],
  ['Joined', 20, (p) => niceTime(p.joinedAt)],
];
const totalOf = (rows, f) => rows.reduce((a, p) => a + (f(p) || 0), 0);
const PARTNER_TOTALS = { 'Total leads': (p) => p.visits.visited, Confirmed: (p) => p.societies.approved, Registered: (p) => p.societies.added, 'Waiting for approval': (p) => p.societies.pending, Rejected: (p) => p.societies.rejected, Interested: (p) => p.visits.outcomes.interested, 'Not interested': (p) => p.visits.outcomes.not_interested, 'Follow up later': (p) => p.visits.outcomes.follow_up, 'Nobody available': (p) => p.visits.outcomes.not_available, 'Other result': (p) => p.visits.outcomes.other, 'Visits today': (p) => p.visits.today, 'Planned visits not done': (p) => p.visits.open, 'Late planned visits': (p) => p.visits.overdue, 'Vendors added': (p) => p.vendors.added };

const LEAD_COLUMNS = [
  ['#', 5, (v, i) => i + 1],
  ['Partner', 20, (v) => v.partner],
  ['Society', 26, (v) => ({ value: v.societyName, fontWeight: 'bold' })],
  ['Visited on', 20, (v) => niceTime(v.visitedAt)],
  ['Result', 16, (v) => toned(OUTCOME_LABELS[v.outcome] || '', v.outcome)],
  ['Partner’s note', 40, (v) => ({ value: v.note || null, wrap: true })],
  ['Address', 30, (v) => ({ value: v.address || null, wrap: true })],
  ['Location (lat, lng)', 22, (v) => latLng(v.visitLat, v.visitLng)],
  ['Map', 10, (v) => link(v.visitLat, v.visitLng)],
  ['How far from the planned spot', 14, (v) => (v.distanceM === null || v.distanceM === undefined ? '' : { value: `${v.distanceM} m`, align: 'right', ...(v.distanceM > 500 ? { textColor: C.badText, fontWeight: 'bold' } : {}) })],
  ['How it started', 22, (v) => (v.source === 'assigned' ? `Given by admin${v.assignedBy ? ` (${v.assignedBy})` : ''}` : 'Partner found it')],
  ['Partner email', 28, (v) => v.partnerEmail],
];
const REG_COLUMNS = [
  ['#', 5, (g, i) => i + 1],
  ['Partner', 20, (g) => g.partner],
  ['Society', 26, (g) => ({ value: g.societyName, fontWeight: 'bold' })],
  ['Status', 20, (g) => toned(REG_STATUS[g.status] || g.status, g.status)],
  ['Registered on', 20, (g) => niceTime(g.createdAt)],
  ['Society phone', 14, (g) => g.phone],
  ['Society email', 28, (g) => g.email],
  ['Contact person', 20, (g) => [g.contactName, g.contactDesignation].filter(Boolean).join(' — ')],
  ['Contact phone', 14, (g) => g.contactPhone],
  ['Contact email', 28, (g) => g.contactEmail],
  ['Address', 34, (g) => ({ value: g.address || null, wrap: true })],
  ['Location (lat, lng)', 22, (g) => latLng(g.lat, g.lng)],
  ['Map', 10, (g) => link(g.lat, g.lng)],
  ['Flats', 8, (g) => ({ value: g.totalUnits, align: 'center' })],
  ['Admin decided on', 20, (g) => niceTime(g.reviewedAt)],
  ['Reason (if rejected)', 30, (g) => ({ value: g.decisionReason || null, wrap: true })],
  ['Reference', 14, (g) => g.referenceCode],
];
const PLANNED_COLUMNS = [
  ['#', 5, (v, i) => i + 1],
  ['Partner', 20, (v) => v.partner],
  ['Society', 26, (v) => ({ value: v.societyName, fontWeight: 'bold' })],
  ['Status', 22, (v) => toned(VISIT_STATUS[v.status] || v.status, v.status)],
  ['Visit by (date)', 14, (v) => niceDay(v.dueDate)],
  ['Given by', 18, (v) => v.assignedBy],
  ['Address', 34, (v) => ({ value: v.address || null, wrap: true })],
  ['Why cancelled', 30, (v) => ({ value: v.cancelReason || null, wrap: true })],
  ['Created', 20, (v) => niceTime(v.createdAt)],
];
const rowsOf = (cols, list) => list.map((x, i) => cols.map(([, , f]) => f(x, i)));
const byPartnerThenTime = (field) => (a, b) => String(a.partner || '').localeCompare(String(b.partner || '')) || String(b[field] || '').localeCompare(String(a[field] || ''));

/**
 * The full report as write-excel-file sheets: Summary, Partners (all-partner report only), Leads, Registered societies,
 * Planned visits. `one` = the partner row when this is one partner's report.
 */
export function partnerWorkbook(data, { one = null } = {}) {
  const period = rangeText(data.range);
  const partners = data.partners || [];
  const visits = data.visits || [];
  const leads = visits.filter((v) => v.status === 'visited').sort(byPartnerThenTime('visitedAt'));
  const planned = visits.filter((v) => v.status !== 'visited').sort(byPartnerThenTime('createdAt'));
  const regs = [...(data.registrations || [])].sort(byPartnerThenTime('createdAt'));
  const sheets = [summarySheet(data, one)];
  if (!one) {
    const sorted = [...partners].sort((a, b) => b.visits.visited - a.visits.visited || b.societies.approved - a.societies.approved || String(a.name).localeCompare(String(b.name)));
    const total = PARTNER_COLUMNS.map(([h], i) => (i === 1 ? 'Total' : PARTNER_TOTALS[h] ? totalOf(sorted, PARTNER_TOTALS[h]) : h === 'Earned (all time)' ? money(totalOf(sorted, (p) => p.earnings.earnedPaise)) : h === 'Not paid out yet' ? money(totalOf(sorted, (p) => p.earnings.balancePaise)) : null));
    sheets.push({ ...tableSheet('Partners', 'All partners', `${period} — most leads first. Earnings are all time.`, PARTNER_COLUMNS, rowsOf(PARTNER_COLUMNS, sorted), sorted.length ? total : null), stickyColumnsCount: 2 });
  }
  const who = one ? `${one.name} — ` : '';
  sheets.push(tableSheet('Leads', `Leads — societies visited (${leads.length})`, `${who}${period}. Green = interested, red = not interested, yellow = follow up later.${data.visitsCapped ? ' Only the newest 5000 visits are listed.' : ''}`, LEAD_COLUMNS, rowsOf(LEAD_COLUMNS, leads)));
  sheets.push(tableSheet('Registered societies', `Registered societies (${regs.length}) — ${regs.filter((g) => g.status === 'approved').length} confirmed`, `${who}${period}. Societies added with "Add society", with their contact details.${data.registrationsCapped ? ' Only the newest 5000 are listed.' : ''}`, REG_COLUMNS, rowsOf(REG_COLUMNS, regs)));
  sheets.push(tableSheet('Planned visits', `Planned and cancelled visits (${planned.length})`, `${who}${period}. Visits the admin gave that are not done yet, or were cancelled.`, PLANNED_COLUMNS, rowsOf(PLANNED_COLUMNS, planned)));
  return sheets;
}

const slug = (t) => String(t || 'partner').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'partner';
/** "nivasa-partners-today-2026-12-27.xlsx" / "…-all-time-…" / "…-2026-12-01_to_2026-12-27.xlsx"; one partner → "nivasa-partner-asha-…". */
export function reportFileName(data, one = null) {
  const r = data.range || {};
  const part = r.key === 'today' ? `today-${r.to}` : r.key === 'all' ? `all-time-${r.to}` : `${r.from}_to_${r.to}`;
  return one ? `nivasa-partner-${slug(one.name)}-${part}.xlsx` : `nivasa-partners-${part}.xlsx`;
}
