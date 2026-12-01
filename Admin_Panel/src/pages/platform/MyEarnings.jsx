import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { useQuery } from '../../lib/hooks.js';
import { formatDate, formatDateTime, formatINR, plural } from '../../lib/format.js';
import { emptyWithdrawal, payToLabel, WITHDRAWAL_STATUS, withdrawalPayload } from '../../lib/subadminEarnings.js';
import { focusFirstError } from '../../lib/validation.js';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, PageSkeleton, QueryState, Tabs } from '../../components/ui.jsx';
import { DataTable } from '../../components/DataTable.jsx';
import { Field, Input, Textarea } from '../../components/Form.jsx';
import { MetricCard } from '../../components/Charts.jsx';
import { Modal } from '../../components/Modal.jsx';
import { useToast } from '../../components/Toast.jsx';

/** Withdrawal request: UPI or bank account. The owner pays it outside NIVASA and marks it paid. */
function WithdrawModal({ availablePaise, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState(emptyWithdrawal);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => (setF((x) => ({ ...x, [k]: e.target.value })), setErrors((x) => (x[k] ? { ...x, [k]: undefined } : x)));
  const submit = async () => {
    if (busy) return;
    const { errors: errs, body } = withdrawalPayload(f, availablePaise);
    setErrors(errs);
    if (!body) return setTimeout(() => focusFirstError(errs), 0);
    setBusy(true);
    try {
      await api.post('/platform/my-earnings/withdrawals', body);
      toast.success('Withdrawal requested. The owner will pay it to you and mark it paid.');
      onDone();
    } catch (err) {
      const fields = Object.fromEntries((err?.details || []).map((d) => [String(d.path || '').split('.')[0], d.message]).filter(([k]) => k));
      if (Object.keys(fields).length) setErrors(fields);
      else toast.error(err?.message || 'Could not request the withdrawal.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      icon="fa-solid fa-money-bill-transfer"
      title="Withdraw earnings"
      subtitle={`Available: ${formatINR(availablePaise)}. The owner sends the money to you and marks the request paid.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon="fa-solid fa-paper-plane" loading={busy} onClick={submit} data-testid="withdraw-submit">
            Request withdrawal
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="withdraw-form">
        <Field label="Amount (₹)" htmlFor="wd-amount" error={errors.amount} hint={`Up to ${formatINR(availablePaise)}`}>
          <Input id="wd-amount" name="amount" value={f.amount} onChange={set('amount')} inputMode="decimal" maxLength={12} placeholder="500" prefix="₹" invalid={Boolean(errors.amount)} />
        </Field>
        <div>
          <p className="form-label">Pay me by</p>
          <Tabs
            tabs={[
              { value: 'upi', label: 'UPI' },
              { value: 'bank', label: 'Bank transfer' },
            ]}
            value={f.method}
            onChange={(m) => (setF((x) => ({ ...x, method: m })), setErrors({}))}
          />
        </div>
        {f.method === 'upi' ? (
          <Field label="UPI ID" htmlFor="wd-upi" error={errors.upiId}>
            <Input id="wd-upi" name="upiId" value={f.upiId} onChange={set('upiId')} maxLength={100} placeholder="name@okaxis" autoComplete="off" invalid={Boolean(errors.upiId)} />
          </Field>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Account holder" htmlFor="wd-holder" error={errors.accountHolder} className="sm:col-span-2">
              <Input id="wd-holder" name="accountHolder" value={f.accountHolder} onChange={set('accountHolder')} maxLength={120} placeholder="As the bank has it" invalid={Boolean(errors.accountHolder)} />
            </Field>
            <Field label="Account number" htmlFor="wd-acc" error={errors.accountNumber}>
              <Input id="wd-acc" name="accountNumber" value={f.accountNumber} onChange={set('accountNumber')} inputMode="numeric" maxLength={22} placeholder="9 to 18 digits" autoComplete="off" invalid={Boolean(errors.accountNumber)} />
            </Field>
            <Field label="IFSC" htmlFor="wd-ifsc" error={errors.ifsc}>
              <Input id="wd-ifsc" name="ifsc" value={f.ifsc} onChange={set('ifsc')} maxLength={11} placeholder="SBIN0001234" autoComplete="off" className="uppercase" invalid={Boolean(errors.ifsc)} />
            </Field>
          </div>
        )}
        <Field label="Note to the owner (optional)" htmlFor="wd-note" error={errors.note}>
          <Textarea id="wd-note" name="note" value={f.note} onChange={set('note')} rows={2} maxLength={300} placeholder="e.g. November earnings" />
        </Field>
        <p className="text-[11px] leading-relaxed text-brand-muted">The account number is stored encrypted and only the platform owner sees it, to make the transfer.</p>
      </div>
    </Modal>
  );
}

/**
 * Sub-admin → My earnings (sub-admins only; GET /platform/my-earnings). Their share of NIVASA's net on vendors they
 * added (the owner sets the % per vendor), withdrawals and the paid jobs behind the money.
 */
export default function MyEarnings() {
  const { user } = useAuth();
  const q = useQuery(() => api.get('/platform/my-earnings'), []);
  const [withdrawing, setWithdrawing] = useState(false);
  const [tab, setTab] = useState('jobs');
  return (
    <QueryState query={q} skeleton={<PageSkeleton cards={4} rows={6} />}>
      {({ wallet: w, vendors, items, withdrawals }) => {
        const open = withdrawals.find((x) => x.status === 'requested');
        const blocked = open ? 'You already have a withdrawal waiting for the owner' : w.availablePaise < 100 ? 'Nothing to withdraw yet' : null;
        return (
          <div data-testid="my-earnings">
            <PageHeader
              title="My earnings"
              subtitle={`${user?.name || 'Your'} share of NIVASA’s earnings from the vendors you added. The platform owner sets the share per vendor and pays your withdrawals.`}
              actions={
                <Button icon="fa-solid fa-money-bill-transfer" disabledReason={blocked} onClick={() => setWithdrawing(true)} data-testid="withdraw-open">
                  Withdraw
                </Button>
              }
            />
            {open && (
              <Alert tone="warning" className="mb-5" title={`Withdrawal of ${formatINR(open.amountPaise)} is waiting for the owner`}>
                Requested {formatDateTime(open.createdAt)} to {payToLabel(open.payTo)}. It leaves your balance once the owner marks it paid.
              </Alert>
            )}
            <div className="mb-6 grid grid-cols-2 gap-4 sm:gap-6 xl:grid-cols-4">
              <MetricCard tone="green" label="Available to withdraw" value={formatINR(w.availablePaise)} icon="fa-solid fa-wallet" testId="wallet-available" />
              <MetricCard tone="purple" label="Balance" value={formatINR(w.balancePaise)} icon="fa-solid fa-scale-balanced" footer={w.requestedPaise ? `${formatINR(w.requestedPaise)} requested` : 'Earned − paid out'} testId="wallet-balance" />
              <MetricCard tone="cyan" label="Earned in total" value={formatINR(w.earnedPaise)} icon="fa-solid fa-sack-dollar" footer={plural(w.paidJobs, 'paid job')} testId="wallet-earned" />
              <MetricCard tone="orange" label="Paid out" value={formatINR(w.paidOutPaise)} icon="fa-solid fa-building-columns" testId="wallet-paid" />
            </div>

            <Card
              className="mb-6"
              bodyClassName="!p-0"
              title={
                <Tabs
                  tabs={[
                    { value: 'jobs', label: `Paid jobs (${items.length})` },
                    { value: 'withdrawals', label: `Withdrawals (${withdrawals.length})` },
                    { value: 'vendors', label: `My vendors (${vendors.length})` },
                  ]}
                  value={tab}
                  onChange={setTab}
                  className="flex-wrap"
                />
              }
            >
              {tab === 'jobs' && (
                <DataTable
                  testId="earnings-jobs"
                  rows={items}
                  rowKey="_id"
                  empty={<EmptyState compact icon="fa-solid fa-receipt" title="No paid jobs yet" message="When a vendor you added gets paid and the owner has set your share, it shows here." />}
                  columns={[
                    { key: 'paidAt', header: 'Paid', render: (r) => formatDate(r.paidAt) },
                    { key: 'title', header: 'Job / order', render: (r) => <span className="font-medium text-gray-700">{r.title}</span> },
                    { key: 'vendor', header: 'Vendor', render: (r) => (r.vendor?._id ? <Link className="link" to={`/admin/vendors/${r.vendor._id}`}>{r.vendor.name || 'Vendor'}</Link> : '—') },
                    { key: 'net', header: 'NIVASA net', align: 'right', render: (r) => formatINR(r.netToPlatformPaise) },
                    { key: 'pct', header: 'Your %', align: 'right', render: (r) => `${r.sharePercent}%` },
                    { key: 'share', header: 'You earned', align: 'right', render: (r) => <b className="text-emerald-600">{formatINR(r.sharePaise)}</b> },
                  ]}
                />
              )}
              {tab === 'withdrawals' && (
                <DataTable
                  testId="earnings-withdrawals"
                  rows={withdrawals}
                  rowKey="_id"
                  empty={<EmptyState compact icon="fa-solid fa-money-bill-transfer" title="No withdrawals yet" />}
                  columns={[
                    { key: 'createdAt', header: 'Requested', render: (r) => formatDateTime(r.createdAt) },
                    { key: 'amount', header: 'Amount', align: 'right', render: (r) => <b>{formatINR(r.amountPaise)}</b> },
                    { key: 'payTo', header: 'To', render: (r) => <span className="font-mono text-[11px]">{payToLabel(r.payTo)}</span> },
                    { key: 'status', header: 'Status', render: (r) => <Badge tone={WITHDRAWAL_STATUS[r.status]?.[1]}>{WITHDRAWAL_STATUS[r.status]?.[0] || r.status}</Badge> },
                    { key: 'ref', header: 'Reference / note', render: (r) => r.reference || r.decisionNote || '—' },
                  ]}
                />
              )}
              {tab === 'vendors' && (
                <DataTable
                  testId="earnings-vendors"
                  rows={vendors}
                  rowKey="_id"
                  empty={<EmptyState compact icon="fa-solid fa-id-card" title="You haven’t added vendors yet" />}
                  columns={[
                    { key: 'name', header: 'Vendor', render: (r) => <Link className="link" to={`/admin/vendors/${r._id}`}>{r.businessName || r.name || 'Vendor'}</Link> },
                    { key: 'kyc', header: 'KYC', render: (r) => <Badge status={r.kycStatus || 'not_submitted'} /> },
                    { key: 'share', header: 'Your share of NIVASA net', align: 'right', render: (r) => (r.sharePercent > 0 ? `${r.sharePercent}%` : <span className="text-gray-400">Not set yet</span>) },
                  ]}
                />
              )}
            </Card>
            <p className="text-[11px] leading-relaxed text-brand-muted">
              Example: a ₹1,000 job with 20% commission (₹200) and a 50% member discount (₹100) leaves NIVASA ₹100. With a 50% share you earn ₹50. Your share is fixed when the payment is recorded; if a payment is refunded, its share is removed.
            </p>
            {withdrawing && <WithdrawModal availablePaise={w.availablePaise} onClose={() => setWithdrawing(false)} onDone={() => (setWithdrawing(false), q.reload())} />}
          </div>
        );
      }}
    </QueryState>
  );
}
