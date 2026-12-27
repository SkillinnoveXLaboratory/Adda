import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api, saveBlob } from '../../lib/api.js';
import { useQuery } from '../../lib/hooks.js';
import { formatDate, formatDateTime, formatINR, formatNumber, formatRelative, todayIST } from '../../lib/format.js';
import { filterPartners, interestRate, OUTCOME_KEYS, OUTCOME_LABELS, partnerWorkbook, RANGES, rangeLabel, reportFileName, SORTS } from '../../lib/partnerReport.js';
import { Alert, Badge, Button, Card, PageHeader, PageSkeleton } from '../../components/ui.jsx';
import { BarChart, DoughnutChart, Legend, MetricCard, SERIES } from '../../components/Charts.jsx';
import { DataTable } from '../../components/DataTable.jsx';
import { Input, SearchInput, Select } from '../../components/Form.jsx';
import { useToast } from '../../components/Toast.jsx';

const OUTCOME_COLORS = { interested: SERIES.green, not_interested: SERIES.orange, follow_up: SERIES.amber, not_available: SERIES.gray, other: SERIES.cyan };
const n = (v) => formatNumber(v || 0);
const dim = (v) => (v ? n(v) : <span className="text-gray-300">0</span>);
const shortDay = (d) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * Master Admin → Partners → Partner dashboard (owner only, GET /platform/partner-insights): totals and daily visits,
 * outcomes, then every partner in one table with all their numbers. Reports (Excel, fetched fresh at click): today, all
 * time, the chosen range, or one partner — Summary, Partners, Leads, Registered societies and Planned visits tabs.
 */
export default function PartnerDashboard() {
  const toast = useToast();
  const [range, setRange] = useState('30d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [view, setView] = useState({ q: '', status: 'all', sort: 'visited' });
  const [downloading, setDownloading] = useState(null);
  const customReady = range !== 'custom' || (from && to && from <= to);
  const query = range === 'custom' ? { range, from, to } : { range };
  const q = useQuery(() => (customReady ? api.get('/platform/partner-insights', query) : Promise.resolve(null)), [range, from, to]);
  const d = q.data;
  const rows = useMemo(() => filterPartners(d?.partners || [], view), [d, view]);

  /** key: 'today' | 'all' | 'range' | a partner id (that partner, current period). Always fetched fresh. */
  const download = async (key, partner = null) => {
    if (downloading) return;
    setDownloading(key);
    try {
      const params = partner ? { ...query, partner: partner._id } : key === 'range' ? query : { range: key };
      const [data, { default: writeExcelFile }] = await Promise.all([api.get('/platform/partner-insights', { ...params, details: '1' }), import('write-excel-file/browser')]);
      const one = partner ? data.partners?.[0] || null : null;
      const blob = await writeExcelFile(partnerWorkbook(data, { one }), { fontFamily: 'Calibri', fontSize: 11 }).toBlob();
      saveBlob(blob, reportFileName(data, one));
      toast.success(partner ? `Report for ${partner.name} downloaded` : `${key === 'today' ? 'Today’s' : key === 'all' ? 'All-time' : rangeLabel(range)} report downloaded`);
    } catch (err) {
      toast.error(err.message || 'Could not build the report');
    } finally {
      setDownloading(null);
    }
  };

  const s = d?.summary;
  const columns = [
    {
      key: 'name',
      header: 'Partner',
      render: (p) => (
        <div className="min-w-[180px]">
          <p className="text-xs font-semibold text-gray-800">{p.name}</p>
          <p className="text-[11px] text-gray-400">{p.email}</p>
          {p.status !== 'active' && <Badge status="disabled" className="mt-1">Disabled</Badge>}
        </div>
      ),
    },
    { key: 'leads', header: 'Total leads', align: 'right', render: (p) => <span className="font-bold text-gray-800">{dim(p.visits.visited)}</span> },
    { key: 'confirmed', header: 'Confirmed', align: 'right', render: (p) => (p.societies.approved ? <span className="font-bold text-emerald-600">{n(p.societies.approved)}</span> : dim(0)) },
    {
      key: 'registered',
      header: 'Registered',
      align: 'right',
      render: (p) => (
        <div className="min-w-[90px]">
          <p className="text-xs font-semibold text-gray-700">{dim(p.societies.added)}</p>
          {p.societies.added > 0 && <p className="text-[11px] text-gray-400">{`${n(p.societies.pending)} waiting · ${n(p.societies.rejected)} rejected`}</p>}
        </div>
      ),
    },
    { key: 'interested', header: 'Interested', align: 'right', render: (p) => dim(p.visits.outcomes.interested) },
    { key: 'today', header: 'Today', align: 'right', render: (p) => (p.visits.today ? <span className="font-bold text-emerald-600">{n(p.visits.today)}</span> : dim(0)) },
    { key: 'split', header: 'On the spot / assigned', align: 'right', render: (p) => `${n(p.visits.selfLogged)} / ${n(p.visits.fromAssigned)}` },
    { key: 'open', header: 'Open', align: 'right', render: (p) => dim(p.visits.open) },
    { key: 'overdue', header: 'Overdue', align: 'right', render: (p) => (p.visits.overdue ? <span className="font-semibold text-rose-600">{n(p.visits.overdue)}</span> : dim(0)) },
    { key: 'cancelled', header: 'Cancelled', align: 'right', render: (p) => dim(p.visits.cancelled) },
    ...OUTCOME_KEYS.filter((k) => k !== 'interested').map((k) => ({ key: k, header: OUTCOME_LABELS[k], align: 'right', render: (p) => dim(p.visits.outcomes[k]) })),
    { key: 'rate', header: 'Interest', align: 'right', render: (p) => (interestRate(p.visits.visited, p.visits.outcomes.interested) ?? '—') + (p.visits.visited ? '%' : '') },
    { key: 'far', header: '> 500 m', align: 'right', render: (p) => (p.visits.far ? <span className="text-amber-600">{n(p.visits.far)}</span> : dim(0)) },
    { key: 'dist', header: 'Avg distance', align: 'right', render: (p) => (p.visits.avgDistanceM === null ? '—' : `${n(p.visits.avgDistanceM)} m`) },
    {
      key: 'last',
      header: 'Last visit',
      render: (p) =>
        p.visits.lastVisitAt ? (
          <div className="min-w-[150px]">
            <p className="truncate text-xs text-gray-700">{p.visits.lastSociety}</p>
            <p className="text-[11px] text-gray-400">
              {formatRelative(p.visits.lastVisitAt)}
              {p.visits.lastOutcome ? ` · ${OUTCOME_LABELS[p.visits.lastOutcome]}` : ''}
            </p>
          </div>
        ) : (
          <span className="text-gray-300">Never</span>
        ),
    },
    { key: 'ven', header: 'Vendors added', align: 'right', render: (p) => `${n(p.vendors.added)} (${n(p.vendors.kycApproved)} KYC ✓)` },
    { key: 'earned', header: 'Earned', align: 'right', render: (p) => formatINR(p.earnings.earnedPaise, { whole: true }) },
    { key: 'balance', header: 'Balance', align: 'right', render: (p) => formatINR(p.earnings.balancePaise, { whole: true }) },
    { key: 'login', header: 'Last sign-in', render: (p) => (p.lastLoginAt ? formatRelative(p.lastLoginAt) : <span className="text-gray-300">Never</span>) },
    { key: 'joined', header: 'Joined', render: (p) => formatDate(p.joinedAt) },
    {
      key: 'report',
      header: 'Report',
      render: (p) => (
        <Button size="sm" variant="outline" icon="fa-solid fa-file-excel" loading={downloading === p._id} disabled={Boolean(downloading) || !customReady} onClick={() => download(p._id, p)} aria-label={`Download report for ${p.name}`} data-testid="partner-report">
          Excel
        </Button>
      ),
    },
  ];

  return (
    <div data-testid="partner-dashboard">
      <PageHeader
        title="Partner dashboard"
        subtitle={d ? `${rangeLabel(d.range.key)}${d.range.from ? ` · ${d.range.from === d.range.to ? d.range.to : `${d.range.from} → ${d.range.to}`}` : ''} · updated ${formatDateTime(d.generatedAt)}` : 'Visits, outcomes and results of every partner'}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon="fa-solid fa-file-arrow-down" loading={downloading === 'today'} disabled={Boolean(downloading)} onClick={() => download('today')} data-testid="report-today">
              Today’s report
            </Button>
            <Button variant="outline" icon="fa-solid fa-file-excel" loading={downloading === 'all'} disabled={Boolean(downloading)} onClick={() => download('all')} data-testid="report-all">
              All-time report
            </Button>
            <Button icon="fa-solid fa-download" loading={downloading === 'range'} disabled={Boolean(downloading)} disabledReason={!customReady ? 'Choose the dates first' : null} onClick={() => download('range')} data-testid="report-range">
              Download this view
            </Button>
          </div>
        }
      />
      <Card className="mb-6" padded>
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[160px]">
            <span className="form-label">Period</span>
            <Select value={range} onChange={(e) => setRange(e.target.value)} data-testid="insights-range">
              {RANGES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </label>
          {range === 'custom' && (
            <>
              <label>
                <span className="form-label">From</span>
                <Input type="date" value={from} max={to || todayIST()} onChange={(e) => setFrom(e.target.value)} data-testid="insights-from" />
              </label>
              <label>
                <span className="form-label">To</span>
                <Input type="date" value={to} min={from || undefined} max={todayIST()} onChange={(e) => setTo(e.target.value)} data-testid="insights-to" />
              </label>
            </>
          )}
          <p className="text-[11px] text-brand-muted sm:ml-auto sm:max-w-sm">“Today” columns, open and overdue visits are always as of now. Earnings are all time. Everything else follows the period.</p>
        </div>
        {range === 'custom' && !customReady && <p className="mt-2 text-[11px] font-medium text-amber-600">Choose a From and To date (From on or before To).</p>}
      </Card>

      {q.error && !d ? (
        <Alert tone="danger" title="Could not load the partner dashboard">
          {q.error.message}{' '}
          <button type="button" className="link" onClick={q.reload}>
            Try again
          </button>
        </Alert>
      ) : !d ? (
        customReady ? <PageSkeleton cards={4} rows={6} /> : null
      ) : (
        <>
          <div className="mb-6 grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4" data-testid="partner-metrics">
            <MetricCard tone="purple" icon="fa-solid fa-user-gear" label="Partners" value={n(s.partners)} footer={`${n(s.active)} active · ${n(s.disabled)} disabled`} footerIcon="fa-solid fa-circle-check" testId="metric-partners" />
            <MetricCard tone="green" icon="fa-solid fa-person-walking" label="Visits today" value={n(s.visitsToday)} footer={`${n(s.partnersVisitingToday)} of ${n(s.active)} partners out today`} footerIcon="fa-solid fa-location-dot" testId="metric-today" />
            <MetricCard tone="cyan" icon="fa-solid fa-map-location-dot" label={`Visits · ${rangeLabel(d.range.key).toLowerCase()}`} value={n(s.visited)} footer={`${n(s.partnersWithVisits)} partners · ${interestRate(s.visited, s.outcomes.interested) ?? 0}% interested`} footerIcon="fa-solid fa-thumbs-up" testId="metric-visited" />
            <MetricCard tone="orange" icon="fa-solid fa-hourglass-half" label="Open visits" value={n(s.open)} footer={s.overdue ? `${n(s.overdue)} overdue` : 'None overdue'} footerIcon="fa-solid fa-triangle-exclamation" testId="metric-open" />
          </div>
          <div className="mb-6 grid grid-cols-1 gap-6 sm:grid-cols-3">
            <MetricCard tone="cyan" icon="fa-solid fa-city" label="Societies added" value={n(s.societiesAdded)} footer={`${n(s.societiesApproved)} approved`} footerIcon="fa-solid fa-check" testId="metric-societies" />
            <MetricCard tone="green" icon="fa-solid fa-id-card" label="Vendors added" value={n(s.vendorsAdded)} footer="By partners in this period" footerIcon="fa-solid fa-store" testId="metric-vendors" />
            <MetricCard tone="purple" icon="fa-solid fa-sack-dollar" label="Partner earnings (all time)" value={formatINR(s.earnedPaise, { whole: true })} footer={`${formatINR(s.balancePaise, { whole: true })} not yet paid out`} footerIcon="fa-solid fa-wallet" testId="metric-earnings" />
          </div>

          <div className="mb-6 grid grid-cols-12 gap-6">
            <Card className="col-span-12 xl:col-span-8" title="Daily visits" actions={<Legend items={[{ label: 'Visits', color: SERIES.purple }, { label: 'Interested', color: SERIES.green }, { label: 'Partners out', color: SERIES.cyan }]} />}>
              <BarChart
                ariaLabel="Partner visits per day"
                labels={d.daily.map((x) => shortDay(x.date))}
                datasets={[
                  { label: 'Visits', data: d.daily.map((x) => x.visits), color: SERIES.purple },
                  { label: 'Interested', data: d.daily.map((x) => x.interested), color: SERIES.green },
                  { label: 'Partners out', data: d.daily.map((x) => x.partners), color: SERIES.cyan },
                ]}
              />
            </Card>
            <Card className="col-span-12 xl:col-span-4" title="Visit outcomes">
              {s.visited ? (
                <>
                  <DoughnutChart labels={OUTCOME_KEYS.map((k) => OUTCOME_LABELS[k])} data={OUTCOME_KEYS.map((k) => s.outcomes[k])} colors={OUTCOME_KEYS.map((k) => OUTCOME_COLORS[k])} centerLabel="Visits" centerValue={n(s.visited)} />
                  <ul className="mt-4 space-y-1.5" data-testid="outcome-list">
                    {OUTCOME_KEYS.map((k) => (
                      <li key={k} className="flex items-center justify-between text-xs text-gray-600">
                        <span className="inline-flex items-center gap-2">
                          <span className="h-2 w-2 rounded-full" style={{ background: OUTCOME_COLORS[k] }} />
                          {OUTCOME_LABELS[k]}
                        </span>
                        <span className="font-semibold text-gray-800">{n(s.outcomes[k])}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="py-10 text-center text-xs text-gray-400">No visits in this period yet.</p>
              )}
              {s.far > 0 && <p className="mt-3 text-[11px] text-amber-600">{`${n(s.far)} visits were marked more than 500 m from the planned spot.`}</p>}
            </Card>
          </div>

          <Card
            title={`All partners (${rows.length}${rows.length !== d.partners.length ? ` of ${d.partners.length}` : ''})`}
            padded={false}
            actions={
              <Link to="/admin/subadmins" className="link text-xs">
                Manage partners
              </Link>
            }
          >
            <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-5 py-3">
              <div className="w-full sm:w-64">
                <SearchInput value={view.q} onChange={(v) => setView((x) => ({ ...x, q: v }))} placeholder="Search name or email…" />
              </div>
              <Select value={view.status} onChange={(e) => setView((x) => ({ ...x, status: e.target.value }))} className="w-auto" aria-label="Status" data-testid="partners-status">
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="disabled">Disabled</option>
              </Select>
              <Select value={view.sort} onChange={(e) => setView((x) => ({ ...x, sort: e.target.value }))} className="w-auto" aria-label="Sort" data-testid="partners-sort">
                {SORTS.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
            <DataTable columns={columns} rows={rows} testId="partners-table" empty={<p className="py-10 text-center text-xs text-gray-400">{d.partners.length ? 'No partner matches the search.' : 'No partners yet — add them under Partners.'}</p>} />
          </Card>
        </>
      )}
    </div>
  );
}
