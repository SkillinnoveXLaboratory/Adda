/**
 * Partner dashboard (owner only): range labels, table sorting and the downloadable CSV report built from
 * GET /platform/partner-insights?details=1. Pure helpers (unit-tested); the page only saves the file.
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

/** One CSV cell: quoted when needed; formula-looking text is prefixed so Excel shows it as text. */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const rupees = (paise) => (Number.isFinite(paise) ? (paise / 100).toFixed(2) : '');
/** ISO time → "2026-12-27 14:05" in India time. */
export function istStamp(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ');
}

export const PARTNER_COLUMNS = [
  ['Partner', (p) => p.name],
  ['Email', (p) => p.email],
  ['Status', (p) => p.status],
  ['Visits today', (p) => p.visits.today],
  ['Visited (range)', (p) => p.visits.visited],
  ['Logged on the spot', (p) => p.visits.selfLogged],
  ['From assigned', (p) => p.visits.fromAssigned],
  ['Assigned (range)', (p) => p.visits.assigned],
  ['Open now', (p) => p.visits.open],
  ['Overdue now', (p) => p.visits.overdue],
  ['Cancelled (range)', (p) => p.visits.cancelled],
  ...OUTCOME_KEYS.map((k) => [OUTCOME_LABELS[k], (p) => p.visits.outcomes[k]]),
  ['Interest rate %', (p) => interestRate(p.visits.visited, p.visits.outcomes.interested) ?? ''],
  ['Visits > 500 m from plan', (p) => p.visits.far],
  ['Avg distance from plan (m)', (p) => p.visits.avgDistanceM ?? ''],
  ['Last visit', (p) => istStamp(p.visits.lastVisitAt)],
  ['Last society', (p) => p.visits.lastSociety],
  ['Last outcome', (p) => OUTCOME_LABELS[p.visits.lastOutcome] || ''],
  ['Societies added (range)', (p) => p.societies.added],
  ['Societies approved', (p) => p.societies.approved],
  ['Societies pending', (p) => p.societies.pending],
  ['Societies rejected', (p) => p.societies.rejected],
  ['Vendors added (range)', (p) => p.vendors.added],
  ['Vendors KYC approved', (p) => p.vendors.kycApproved],
  ['Earned all time (₹)', (p) => rupees(p.earnings.earnedPaise)],
  ['Paid out (₹)', (p) => rupees(p.earnings.paidOutPaise)],
  ['Balance (₹)', (p) => rupees(p.earnings.balancePaise)],
  ['Paid jobs', (p) => p.earnings.paidJobs],
  ['Permissions', (p) => p.permissions],
  ['Last sign-in', (p) => istStamp(p.lastLoginAt)],
  ['Joined', (p) => istStamp(p.joinedAt)],
];

const VISIT_COLUMNS = [
  ['Partner', (v) => v.partner],
  ['Partner email', (v) => v.partnerEmail],
  ['Society', (v) => v.societyName],
  ['Address', (v) => v.address],
  ['Status', (v) => v.status],
  ['Source', (v) => (v.source === 'assigned' ? `Assigned${v.assignedBy ? ` by ${v.assignedBy}` : ''}` : 'Logged on the spot')],
  ['Due date', (v) => v.dueDate],
  ['Visited at', (v) => istStamp(v.visitedAt)],
  ['Outcome', (v) => OUTCOME_LABELS[v.outcome] || ''],
  ['Note', (v) => v.note],
  ['Distance from plan (m)', (v) => v.distanceM ?? ''],
  ['GPS accuracy (m)', (v) => v.accuracyM ?? ''],
  ['Latitude', (v) => v.visitLat ?? ''],
  ['Longitude', (v) => v.visitLng ?? ''],
  ['Cancel reason', (v) => v.cancelReason],
  ['Created', (v) => istStamp(v.createdAt)],
];

/** Full report: title + summary, one row per partner (every column), then every visit in the range. */
export function partnerReportCsv(data) {
  const s = data.summary || {};
  const range = data.range?.key === 'all' ? `All time (to ${data.range.to})` : data.range?.from === data.range?.to ? data.range?.to : `${data.range?.from} to ${data.range?.to}`;
  const rows = [
    ['NIVASA partner report'],
    ['Range', range],
    ['Generated (IST)', istStamp(data.generatedAt)],
    [],
    ['Summary'],
    ['Partners', s.partners],
    ['Active partners', s.active],
    ['Visits today', s.visitsToday],
    ['Partners who visited today', s.partnersVisitingToday],
    ['Visits in range', s.visited],
    ['Open visits now', s.open],
    ['Overdue visits now', s.overdue],
    ...OUTCOME_KEYS.map((k) => [`${OUTCOME_LABELS[k]} (range)`, s.outcomes?.[k] ?? 0]),
    ['Societies added (range)', s.societiesAdded],
    ['Vendors added (range)', s.vendorsAdded],
    ['Partner earnings all time (₹)', rupees(s.earnedPaise)],
    [],
    ['Partners'],
    PARTNER_COLUMNS.map(([h]) => h),
    ...(data.partners || []).map((p) => PARTNER_COLUMNS.map(([, f]) => f(p))),
  ];
  if (Array.isArray(data.visits)) {
    rows.push([], [`Visits (${data.visits.length}${data.visitsCapped ? ', newest 5000 only' : ''})`], VISIT_COLUMNS.map(([h]) => h), ...data.visits.map((v) => VISIT_COLUMNS.map(([, f]) => f(v))));
  }
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** "nivasa-partners-today-2026-12-27.csv" / "nivasa-partners-all-time-2026-12-27.csv" / "…-2026-12-01_to_2026-12-27.csv". */
export function reportFileName(data) {
  const r = data.range || {};
  const part = r.key === 'today' ? `today-${r.to}` : r.key === 'all' ? `all-time-${r.to}` : `${r.from}_to_${r.to}`;
  return `nivasa-partners-${part}.csv`;
}
