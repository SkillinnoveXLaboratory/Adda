import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { useAction, useDebounced, usePaged, useQuery } from '../../lib/hooks.js';
import { formatDate, formatDateTime, formatRelative, plural, todayIST } from '../../lib/format.js';
import { distanceNote, formatDistance, OUTCOME_TONE, VISIT_TABS, visitFieldFor, visitForm, visitPayload } from '../../lib/visits.js';
import { Alert, Badge, Button, EmptyState, Icon, KeyValue, PageHeader, Tabs } from '../../components/ui.jsx';
import { DataTable, Pagination, Toolbar } from '../../components/DataTable.jsx';
import { Field, Input, SearchInput, Select, Textarea } from '../../components/Form.jsx';
import { Drawer, Modal, ReasonDialog } from '../../components/Modal.jsx';
import { LocationFields } from '../../components/LocationFields.jsx';
import { LocationInfo } from '../../components/LocationInfo.jsx';
import { useToast } from '../../components/Toast.jsx';

/** Where the visit stands: assigned (with due date), visited (when), cancelled. */
function StatusCell({ v }) {
  const overdue = v.status === 'assigned' && v.dueDate && v.dueDate < todayIST();
  return (
    <div className="space-y-1">
      <Badge status={v.status}>{v.status === 'assigned' ? 'To visit' : undefined}</Badge>
      {v.status === 'assigned' && v.dueDate && <p className={`text-[11px] ${overdue ? 'font-semibold text-rose-500' : 'text-gray-400'}`}>{overdue ? 'Overdue · ' : 'By '}{formatDate(v.dueDate)}</p>}
      {v.status === 'visited' && <p className="text-[11px] text-gray-400" title={formatDateTime(v.visitedAt)}>{formatRelative(v.visitedAt)}</p>}
      <p className="text-[10px] text-gray-400">{v.source === 'self' ? 'Logged by the partner' : `Assigned by ${v.assignedBy?.name || '—'}`}</p>
    </div>
  );
}

/** What the partner reported: outcome, note, where they stood (and how far from the planned spot). */
function ReportCell({ v }) {
  if (v.status !== 'visited') return <span className="text-gray-300">{v.status === 'cancelled' ? v.cancelReason || 'Cancelled' : 'Not visited yet'}</span>;
  const d = distanceNote(v);
  return (
    <div className="max-w-[320px] space-y-1">
      <Badge tone={OUTCOME_TONE[v.outcome]}>{v.outcomeLabel}</Badge>
      {v.note && <p className="line-clamp-2 text-[11px] leading-snug text-gray-600">“{v.note}”</p>}
      {d && (
        <p className={`text-[11px] font-medium ${d.far ? 'text-amber-600' : 'text-emerald-600'}`}>
          <Icon name={d.far ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-location-dot'} className="mr-1 text-[10px]" />
          {d.text}
        </p>
      )}
    </div>
  );
}

/** Assign a visit, or edit one that is still to be done. */
function VisitModal({ visit, partners, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => visitForm(visit));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const choices = partners.filter((p) => p.active || p._id === f.partnerId);
  const save = async () => {
    const { errors: errs, body } = visitPayload(f, { original: visit, today: todayIST() });
    setErrors(errs);
    if (!body) return;
    setSaving(true);
    try {
      const saved = visit ? await api.patch(`/platform/visits/${visit._id}`, body) : await api.post('/platform/visits', body);
      toast.success(visit ? 'Visit updated' : `Visit assigned to ${saved.partner?.name || 'the partner'} — it shows in their app under My visits`);
      onSaved();
    } catch (err) {
      const d = err?.details?.[0];
      setErrors(d ? { [visitFieldFor(d.path)]: d.message } : { form: err?.message || 'Could not save the visit.' });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={saving}
      size="lg"
      icon="fa-solid fa-person-walking-arrow-right"
      title={visit ? 'Edit visit' : 'Assign a visit'}
      subtitle="The partner sees it in the NIVASA app under My visits, goes there, and marks it visited with their current location and a note."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button icon="fa-regular fa-floppy-disk" loading={saving} onClick={save} data-testid="visit-save">
            {visit ? 'Save changes' : 'Assign visit'}
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="visit-form">
        {errors.form && (
          <Alert tone="danger" className="!mb-0">
            {errors.form}
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Partner" htmlFor="visit-partner" required error={errors.partnerId}>
            <Select id="visit-partner" name="partnerId" value={f.partnerId} onChange={(e) => set({ partnerId: e.target.value })} invalid={Boolean(errors.partnerId)} data-testid="visit-partner">
              <option value="">Choose a partner…</option>
              {choices.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name} · {p.email}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Visit by (optional)" htmlFor="visit-due" error={errors.dueDate}>
            <Input id="visit-due" name="dueDate" type="date" min={todayIST()} value={f.dueDate} onChange={(e) => set({ dueDate: e.target.value })} invalid={Boolean(errors.dueDate)} data-testid="visit-due" />
          </Field>
        </div>
        <Field label="Society name" htmlFor="visit-society" required error={errors.societyName}>
          <Input id="visit-society" name="societyName" value={f.societyName} onChange={(e) => set({ societyName: e.target.value })} maxLength={120} placeholder="e.g. Reed Rose Co-op Housing Society" invalid={Boolean(errors.societyName)} data-testid="visit-society" />
        </Field>
        <Field label="Address (optional)" htmlFor="visit-address" error={errors.address}>
          <Textarea id="visit-address" name="address" rows={2} maxLength={300} value={f.address} onChange={(e) => set({ address: e.target.value })} placeholder="Street, area, city" invalid={Boolean(errors.address)} data-testid="visit-address" />
        </Field>
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-700">Planned spot on the map (optional)</p>
          <LocationFields value={{ lat: f.lat, lng: f.lng, label: f.label }} onChange={set} errors={errors} searchHint="Search the society’s address and pick a result. The app shows the partner how far they were from this spot." emptyHint="Optional. With a spot, you’ll see how far from it the partner was when they marked the visit." />
        </div>
        <Field label="Instructions for the partner (optional)" htmlFor="visit-instructions" error={errors.instructions}>
          <Textarea id="visit-instructions" name="instructions" rows={2} maxLength={500} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="e.g. Meet the secretary, Mr. Joshi, after 6 PM" invalid={Boolean(errors.instructions)} data-testid="visit-instructions" />
        </Field>
      </div>
    </Modal>
  );
}

/** Everything about one visit: the plan, the report, the map points. */
function VisitDrawer({ v, manage, onClose, onEdit, onCancel }) {
  const d = distanceNote(v);
  return (
    <Drawer
      open
      onClose={onClose}
      title={v.societyName}
      subtitle={`${v.partner?.name || 'Partner'} · ${v.status === 'assigned' ? 'To visit' : v.status === 'visited' ? `Visited ${formatDateTime(v.visitedAt)}` : 'Cancelled'}`}
      footer={
        manage && v.status === 'assigned' ? (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button variant="danger-outline" icon="fa-solid fa-ban" onClick={onCancel}>
              Cancel visit
            </Button>
            <Button icon="fa-regular fa-pen-to-square" onClick={onEdit}>
              Edit
            </Button>
          </div>
        ) : null
      }
    >
      <div className="space-y-6" data-testid="visit-drawer">
        <section>
          <h3 className="mb-3 text-[11px] font-bold uppercase tracking-wider text-brand">Plan</h3>
          <KeyValue
            items={[
              ['Partner', v.partner ? `${v.partner.name} · ${v.partner.email}` : '—'],
              ['Source', v.source === 'self' ? 'Logged by the partner on the spot' : `Assigned by ${v.assignedBy?.name || '—'} on ${formatDate(v.createdAt)}`],
              ['Address', v.address],
              ['Visit by', v.dueDate ? formatDate(v.dueDate) : null],
              ['Planned spot', <LocationInfo key="p" location={v.location} empty="No spot given" testId="visit-planned" />],
              ['Instructions', v.instructions],
            ]}
          />
        </section>
        {v.status === 'visited' && (
          <section>
            <h3 className="mb-3 text-[11px] font-bold uppercase tracking-wider text-brand">Visit report</h3>
            <KeyValue
              items={[
                ['Visited', formatDateTime(v.visitedAt)],
                ['Outcome', <Badge key="o" tone={OUTCOME_TONE[v.outcome]}>{v.outcomeLabel}</Badge>],
                ['Note', v.note],
                ['Where the partner was', <LocationInfo key="w" location={v.visitLocation} testId="visit-actual" />],
                ['Phone accuracy', v.accuracyM !== null ? `± ${formatDistance(v.accuracyM)}` : 'Not reported'],
                ['Distance from the plan', d ? <span key="d" className={d.far ? 'font-semibold text-amber-600' : 'text-emerald-600'}>{d.text}</span> : 'No planned spot'],
              ]}
            />
            <p className="mt-3 text-[11px] text-gray-400">The location is the phone’s GPS when the partner tapped “Mark visited”.</p>
          </section>
        )}
        {v.status === 'cancelled' && (
          <Alert tone="info">
            Cancelled {formatDateTime(v.cancelledAt)}
            {v.cancelReason ? ` — ${v.cancelReason}` : ''}.
          </Alert>
        )}
      </div>
    </Drawer>
  );
}

/**
 * Master Admin → Partner visits (area `visits`, skills/partner-visits): every partner's society visits — planned
 * (assigned here) and done (marked in the app with GPS, outcome and note). Assign / edit / cancel need visits.manage.
 */
export default function PartnerVisits() {
  const { canManage } = useAuth();
  const toast = useToast();
  const manage = canManage('visits');
  const [status, setStatus] = useState('');
  const [partner, setPartner] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const partners = useQuery(() => api.get('/platform/visits/partners'), []);
  const list = usePaged((p) => api.get('/platform/visits', { ...p, status: status || undefined, partner: partner || undefined }), { status, partner, q });
  const [editing, setEditing] = useState(null); // null | 'new' | visit
  const [open, setOpen] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [cancel, cancelBusy] = useAction((v, reason) => api.post(`/platform/visits/${v._id}/cancel`, { reason: reason || undefined }), { toast, success: 'Visit cancelled', onDone: () => (setCancelling(null), setOpen(null), list.reload()) });
  const counts = list.data?.counts || {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const partnerItems = partners.data?.items || [];

  const columns = [
    {
      key: 'society',
      header: 'Society',
      render: (v) => (
        <div className="max-w-[260px]">
          <p className="font-semibold text-gray-700">{v.societyName}</p>
          {v.address && <p className="line-clamp-1 text-[11px] text-gray-400">{v.address}</p>}
        </div>
      ),
    },
    { key: 'partner', header: 'Partner', render: (v) => <div><p className="text-gray-700">{v.partner?.name || '—'}</p><p className="text-[11px] text-gray-400">{v.partner?.email}</p></div> },
    { key: 'status', header: 'Status', render: (v) => <StatusCell v={v} /> },
    { key: 'report', header: 'Report', render: (v) => <ReportCell v={v} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (v) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          {manage && v.status === 'assigned' && (
            <>
              <Button size="xs" variant="ghost" icon="fa-regular fa-pen-to-square" onClick={() => setEditing(v)} aria-label={`Edit visit to ${v.societyName}`} data-testid="visit-edit">
                Edit
              </Button>
              <Button size="xs" variant="ghost" icon="fa-solid fa-ban" onClick={() => setCancelling(v)} aria-label={`Cancel visit to ${v.societyName}`} data-testid="visit-cancel">
                Cancel
              </Button>
            </>
          )}
          <Button size="xs" variant="outline" onClick={() => setOpen(v)} data-testid="visit-open">
            Details
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div data-testid="visits-page">
      <PageHeader
        title="Partner visits"
        subtitle="Societies your partners visited — when, where they were (phone GPS), what happened and their note — and visits you planned for them."
        actions={
          <>
            <Button variant="outline" icon="fa-solid fa-rotate-right" onClick={list.reload} loading={list.reloading}>
              Refresh
            </Button>
            {manage && (
              <Button icon="fa-solid fa-plus" onClick={() => setEditing('new')} disabledReason={partners.data && !partnerItems.some((p) => p.active) ? 'Add a partner first (Partners page)' : null} data-testid="visit-assign">
                Assign visit
              </Button>
            )}
          </>
        }
      />
      {!manage && (
        <Alert tone="info" className="mb-4">
          You can see every visit. Assigning, editing or cancelling visits needs “Partner visits · manage”.
        </Alert>
      )}
      <Tabs className="mb-4 flex-wrap" tabs={VISIT_TABS.map((t) => ({ ...t, count: list.data ? (t.value ? counts[t.value] || 0 : total) : undefined }))} value={status} onChange={setStatus} />
      <div className="card">
        <Toolbar right={list.data && <span className="text-[11px] text-brand-muted">{plural(list.data.total, 'visit', 'visits')}</span>}>
          <Select value={partner} onChange={(e) => setPartner(e.target.value)} className="w-full sm:w-60" aria-label="Partner" data-testid="visit-filter-partner">
            <option value="">All partners</option>
            {partnerItems.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
                {p.active ? '' : ' (disabled)'}
              </option>
            ))}
          </Select>
          <SearchInput value={search} onChange={setSearch} placeholder="Society name…" className="w-full sm:w-64" />
        </Toolbar>
        <DataTable
          testId="visits-table"
          columns={columns}
          rows={list.data?.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          dim={list.reloading}
          onRowClick={setOpen}
          empty={
            <EmptyState
              compact
              icon="fa-solid fa-person-walking"
              title={status || partner || q ? 'No visits here' : 'No visits yet'}
              message={status || partner || q ? undefined : 'Partners record visits in the NIVASA app (Home → My visits). You can also plan visits for them here.'}
              action={manage && !status && !partner && !q ? <Button size="xs" icon="fa-solid fa-plus" onClick={() => setEditing('new')}>Assign visit</Button> : undefined}
            />
          }
        />
        {list.data && <Pagination page={list.page} pages={list.data.pages} total={list.data.total} limit={list.limit} onPage={list.setPage} />}
      </div>
      {editing && <VisitModal visit={editing === 'new' ? null : editing} partners={partnerItems} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), setOpen(null), list.reload())} />}
      {open && <VisitDrawer v={open} manage={manage} onClose={() => setOpen(null)} onEdit={() => setEditing(open)} onCancel={() => setCancelling(open)} />}
      <ReasonDialog
        open={Boolean(cancelling)}
        onClose={() => setCancelling(null)}
        onSubmit={(r) => cancel(cancelling, r)}
        busy={cancelBusy}
        required={false}
        title="Cancel this visit?"
        message={cancelling ? `${cancelling.partner?.name || 'The partner'} will no longer see “${cancelling.societyName}” under To visit. The visit stays here as cancelled.` : ''}
        label="Reason (optional)"
        placeholder="e.g. The society already joined"
        confirmLabel="Cancel visit"
      />
    </div>
  );
}
