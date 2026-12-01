import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAction, usePaged } from '../../lib/hooks.js';
import { formatDateTime, formatINR, plural } from '../../lib/format.js';
import { payToLabel, WITHDRAWAL_STATUS } from '../../lib/subadminEarnings.js';
import { Alert, Badge, Button, Card, CopyField, EmptyState, PageHeader, Tabs } from '../../components/ui.jsx';
import { DataTable, Pagination } from '../../components/DataTable.jsx';
import { Field, Input } from '../../components/Form.jsx';
import { Modal, ReasonDialog } from '../../components/Modal.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useCounts } from '../../layout/Portals.jsx';

const FILTERS = [
  { value: 'requested', label: 'Waiting to pay' },
  { value: 'paid', label: 'Paid' },
  { value: 'rejected', label: 'Rejected' },
  { value: '', label: 'All' },
];

/** Owner confirms the transfer: the UTR / UPI reference is required and the amount leaves the sub-admin's wallet. */
function MarkPaidModal({ item, onClose, onDone }) {
  const toast = useToast();
  const [reference, setReference] = useState('');
  const [error, setError] = useState(null);
  const [pay, busy] = useAction(() => api.post(`/platform/subadmin-payouts/${item._id}/decision`, { decision: 'paid', reference: reference.trim() }), { toast, success: 'Marked paid — removed from the sub-admin’s balance', onDone });
  const submit = () => {
    if (reference.trim().length < 4) return setError('Enter the bank / UPI transaction reference (UTR), at least 4 characters');
    pay();
  };
  const p = item.payTo || {};
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      icon="fa-solid fa-building-columns"
      title={`Pay ${formatINR(item.amountPaise)} to ${item.subAdmin?.name || 'the sub-admin'}`}
      subtitle="Send the money from your bank or UPI app first, then record the reference here."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="success" icon="fa-solid fa-check" loading={busy} onClick={submit} data-testid="payout-mark-paid">
            I have paid — mark paid
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="payout-pay-to">
        {p.method === 'upi' ? (
          <CopyField label="UPI ID" value={p.upiId} />
        ) : (
          <>
            <CopyField label="Account holder" value={p.accountHolder} mono={false} />
            <CopyField label="Account number" value={p.accountNumber || `••${p.accountLast4}`} testId="payout-account-number" />
            <CopyField label="IFSC" value={p.ifsc} />
          </>
        )}
        <CopyField label="Amount (₹)" value={(item.amountPaise / 100).toFixed(2)} />
        {item.note && <Alert tone="info">Note from the sub-admin: {item.note}</Alert>}
        <Field label="Transaction reference (UTR / UPI ref)" htmlFor="payout-ref" error={error}>
          <Input id="payout-ref" name="reference" value={reference} onChange={(e) => (setReference(e.target.value), setError(null))} maxLength={100} placeholder="e.g. 432198765432" autoComplete="off" invalid={Boolean(error)} data-testid="payout-reference" />
        </Field>
      </div>
    </Modal>
  );
}

/**
 * Owner → Sub-admin payouts (GET /platform/subadmin-payouts). Each sub-admin's wallet (share of NIVASA's net on the
 * vendors they added) and their withdrawal requests. NIVASA never moves this money itself: the owner pays and
 * records the reference. One decision per request, kept for the audit trail.
 */
export default function SubAdminPayouts() {
  const toast = useToast();
  const { refreshCounts } = useCounts();
  const [status, setStatus] = useState('requested');
  const list = usePaged((p) => api.get('/platform/subadmin-payouts', { ...p, status: status || undefined }), { status });
  const [paying, setPaying] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const done = () => (setPaying(null), setRejecting(null), list.reload(), refreshCounts());
  const [reject, rejectingBusy] = useAction((note) => api.post(`/platform/subadmin-payouts/${rejecting._id}/decision`, { decision: 'rejected', note }), { toast, success: 'Request rejected — the amount is back in the sub-admin’s available balance', onDone: done });
  const d = list.data;
  return (
    <div data-testid="subadmin-payouts">
      <PageHeader title="Sub-admin payouts" subtitle="What each sub-admin earned from the vendors they added (their share of NIVASA’s net, set on each vendor page) and their withdrawal requests. Pay them from your bank or UPI, then mark the request paid with the reference." />

      <Card className="mb-6" bodyClassName="!p-0" title="Wallets">
        <DataTable
          testId="subadmin-wallets"
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          rows={d?.subAdmins}
          empty={<EmptyState compact icon="fa-solid fa-user-gear" title="No sub-admins yet" />}
          columns={[
            { key: 'name', header: 'Sub-admin', render: (r) => (<div className="min-w-0"><p className="truncate font-semibold text-gray-700">{r.name || 'Unnamed'}</p><p className="truncate text-[11px] text-gray-400">{r.email}</p></div>) },
            { key: 'earned', header: 'Earned', align: 'right', render: (r) => formatINR(r.earnedPaise) },
            { key: 'paid', header: 'Paid out', align: 'right', render: (r) => formatINR(r.paidOutPaise) },
            { key: 'req', header: 'Requested', align: 'right', render: (r) => (r.requestedPaise ? <b className="text-amber-600">{formatINR(r.requestedPaise)}</b> : '—') },
            { key: 'bal', header: 'Balance', align: 'right', render: (r) => <b>{formatINR(r.balancePaise)}</b> },
            { key: 'jobs', header: 'Paid jobs', align: 'right', render: (r) => plural(r.paidJobs, 'job') },
          ]}
        />
      </Card>

      <Card bodyClassName="!p-0" title={<Tabs tabs={FILTERS} value={status} onChange={setStatus} className="flex-wrap" />}>
        <DataTable
          testId="subadmin-payout-requests"
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          dim={list.reloading}
          rows={d?.items}
          empty={<EmptyState compact icon="fa-solid fa-hand-holding-dollar" title={status === 'requested' ? 'No withdrawals waiting' : 'Nothing here'} />}
          columns={[
            { key: 'createdAt', header: 'Requested', render: (r) => formatDateTime(r.createdAt) },
            { key: 'who', header: 'Sub-admin', render: (r) => r.subAdmin?.name || r.subAdmin?.email || '—' },
            { key: 'amount', header: 'Amount', align: 'right', render: (r) => <b>{formatINR(r.amountPaise)}</b> },
            { key: 'to', header: 'Pay to', render: (r) => <span className="font-mono text-[11px]">{payToLabel(r.payTo)}</span> },
            { key: 'status', header: 'Status', render: (r) => <Badge tone={WITHDRAWAL_STATUS[r.status]?.[1]}>{WITHDRAWAL_STATUS[r.status]?.[0] || r.status}</Badge> },
            { key: 'ref', header: 'Reference / note', render: (r) => r.reference || r.decisionNote || r.note || '—' },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: (r) =>
                r.status === 'requested' ? (
                  <div className="flex justify-end gap-2">
                    <Button size="xs" variant="danger-outline" onClick={() => setRejecting(r)}>
                      Reject
                    </Button>
                    <Button size="xs" variant="success" icon="fa-solid fa-check" onClick={() => setPaying(r)} data-testid="payout-pay-open">
                      Pay
                    </Button>
                  </div>
                ) : null,
            },
          ]}
        />
        {d && <Pagination page={list.page} pages={d.pages} total={d.total} limit={list.limit} onPage={list.setPage} />}
      </Card>

      {paying && <MarkPaidModal item={paying} onClose={() => setPaying(null)} onDone={done} />}
      <ReasonDialog open={Boolean(rejecting)} onClose={() => setRejecting(null)} onSubmit={(n) => reject(n)} busy={rejectingBusy} label="Reason (shown to the sub-admin)" placeholder="e.g. Bank details don’t match — please request again" title="Reject withdrawal" confirmLabel="Reject" message={rejecting ? `${formatINR(rejecting.amountPaise)} goes back to ${rejecting.subAdmin?.name || 'the sub-admin'}’s available balance. Nothing is paid.` : ''} />
    </div>
  );
}
