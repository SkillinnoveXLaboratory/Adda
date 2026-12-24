import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { useDebounced, usePaged } from '../../lib/hooks.js';
import { formatDateTime, formatNumber, formatRelative, plural } from '../../lib/format.js';
import { propertyTypeLabel } from '../../lib/propertyDetails.js';
import { Alert, Badge, Button, EmptyState, PageHeader, Tabs } from '../../components/ui.jsx';
import { DataTable, Pagination, Toolbar } from '../../components/DataTable.jsx';
import { SearchInput } from '../../components/Form.jsx';

const TABS = [
  { value: '', label: 'All' },
  { value: 'submitted', label: 'Waiting' },
  { value: 'under_review', label: 'Under review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

/**
 * Master Admin → Add society (permission area `onboarding`): societies this admin added (GET /platform/my-society-registrations)
 * and the "Add society" button (onboarding.manage). Every society added here waits for approval in Applications.
 */
export default function AddSociety() {
  const navigate = useNavigate();
  const { canManage, canView, isOwner } = useAuth();
  const manage = canManage('onboarding');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const list = usePaged((p) => api.get('/platform/my-society-registrations', { ...p, status: status || undefined, sort: '-createdAt' }), { status, q });
  const columns = [
    { key: 'ref', header: 'Reference', render: (r) => <span className="font-mono text-[11px] font-semibold text-brand">{r.referenceCode}</span> },
    { key: 'name', header: 'Society', render: (r) => <div><p className="font-semibold text-gray-700">{r.societyName}</p><p className="text-[11px] text-gray-400">{r.city || '—'}</p></div> },
    { key: 'type', header: 'Property', render: (r) => propertyTypeLabel(r.propertyType) || <span className="text-gray-300">—</span> },
    { key: 'units', header: 'Flats / plots', align: 'right', render: (r) => (r.totalUnits ? formatNumber(r.totalUnits) : '—') },
    { key: 'when', header: 'Sent', render: (r) => (r.submittedAt ? <span title={formatDateTime(r.submittedAt)}>{formatRelative(r.submittedAt)}</span> : '—') },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <div className="max-w-[260px]">
          <Badge status={r.status}>{r.status === 'submitted' ? 'Waiting for approval' : undefined}</Badge>
          {r.status === 'rejected' && r.decisionReason && <p className="mt-1 text-[11px] leading-snug text-rose-500">{r.decisionReason}</p>}
          {r.status === 'approved' && r.society && canView('societies') && (
            <Link to={`/admin/societies/${r.society}`} className="link mt-1 block text-[11px]">
              Open society
            </Link>
          )}
        </div>
      ),
    },
  ];
  return (
    <div>
      <PageHeader
        title="Add society"
        subtitle="Societies you added for owners who can’t register themselves. Each one waits for approval before it goes live."
        actions={
          <>
            <Button variant="outline" icon="fa-solid fa-rotate-right" onClick={list.reload} loading={list.reloading}>
              Refresh
            </Button>
            {manage && (
              <Button icon="fa-solid fa-plus" onClick={() => navigate('/admin/add-society/new')} data-testid="add-society-open">
                Add society
              </Button>
            )}
          </>
        }
      />
      <Alert tone="info" className="mb-4">
        {isOwner ? 'Societies you add appear in Applications. Review them there like any other application.' : 'Someone else — the owner or another Partner — approves or rejects the societies you add. You can follow them here.'}
      </Alert>
      <Tabs className="mb-4" tabs={TABS} value={status} onChange={setStatus} />
      <div className="card">
        <Toolbar right={list.data && <span className="text-[11px] text-brand-muted">{plural(list.data.total, 'society', 'societies')}</span>}>
          <SearchInput value={search} onChange={setSearch} placeholder="Society or reference…" className="w-full sm:w-72" />
        </Toolbar>
        <DataTable
          testId="add-society-table"
          columns={columns}
          rows={list.data?.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          dim={list.reloading}
          empty={
            <EmptyState
              compact
              icon="fa-solid fa-city"
              title={status || q ? 'No societies here' : 'You haven’t added a society yet'}
              message={status || q ? undefined : 'Add a society on behalf of its committee: property facts, address and map location, first admin and the sanctioned layout plan.'}
              action={manage && !status && !q ? <Button size="xs" icon="fa-solid fa-plus" onClick={() => navigate('/admin/add-society/new')}>Add society</Button> : undefined}
            />
          }
        />
        {list.data && <Pagination page={list.page} pages={list.data.pages} total={list.data.total} limit={list.limit} onPage={list.setPage} />}
      </div>
    </div>
  );
}
