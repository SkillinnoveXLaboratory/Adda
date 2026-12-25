import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, Chips, ErrorState, Field, Hint, LoadingList, PillToggle, SectionTitle, T } from '../../../../components/ui';
import { CardHead, PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction, useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime, money } from '../../../../lib/format';
import { emptyWithdrawal, payToLabel, withdrawalPayload } from '../../../../lib/withdrawal';
import { colors } from '../../../../theme';

/** Same labels as Master Admin (lib/subadminEarnings.js): the owner pays partner withdrawals. */
const WITHDRAWAL_STATUS = { requested: ['Waiting for the owner', 'warning'], paid: ['Paid', 'success'], rejected: ['Rejected', 'danger'] };
const plural = (n, word) => `${n || 0} ${word}${n === 1 ? '' : 's'}`;

/**
 * Partner → My earnings (Master Admin → My earnings; any partner, no area permission; GET /platform/my-earnings).
 * Their share of NIVASA's net on vendors they added (the owner sets the % per vendor), withdrawals and the paid jobs.
 */
export default function PartnerMyEarnings() {
  const q = useApi('/platform/my-earnings');
  return (
    <PartnerScreen tab title="My earnings" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !q.data ? <LoadingList rows={4} card={90} /> : null}
      {q.error && !q.data ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {q.data ? <Body d={q.data} onChanged={q.reload} /> : null}
    </PartnerScreen>
  );
}

function Stat({ label, value, foot, tone, testID }) {
  return (
    <View style={styles.stat} testID={testID}>
      <T size={11} weight="bold" color={colors.muted} numberOfLines={2}>
        {label}
      </T>
      <T size={17} weight="extrabold" color={tone || colors.navy} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </T>
      {foot ? (
        <T size={10.5} color={colors.muted} numberOfLines={2}>
          {foot}
        </T>
      ) : null}
    </View>
  );
}

function Body({ d, onChanged }) {
  const { user, canView } = useAuth();
  const toast = useToast();
  const { wallet: w, vendors, items, withdrawals } = d;
  const [tab, setTab] = useState('jobs');
  const [form, setForm] = useState(null); // null = closed
  const [errors, setErrors] = useState({});
  const set = (k) => (v) => (setForm((f) => ({ ...f, [k]: v })), setErrors((e) => ({ ...e, [k]: null })));
  const open = withdrawals.find((x) => x.status === 'requested');
  const blocked = open ? 'You already have a withdrawal waiting for the owner' : w.availablePaise < 100 ? 'Nothing to withdraw yet' : null;
  const openVendor = (id) => (id && canView('vendors') ? () => router.push(`/partner/vendors/${id}`) : undefined);

  const [submit, busy] = useAction(async () => {
    const { errors: errs, body } = withdrawalPayload(form, w.availablePaise);
    setErrors(errs);
    if (!body) return;
    try {
      await api('/platform/my-earnings/withdrawals', { method: 'POST', body });
      toast.success('Withdrawal requested. The owner will pay it to you and mark it paid.');
      setForm(null);
      onChanged();
    } catch (err) {
      const fields = Object.fromEntries((err?.details || []).map((x) => [String(x.path || '').split('.')[0], x.message]).filter(([k]) => k));
      if (Object.keys(fields).length) setErrors(fields);
      else toast.error(err?.message || 'Could not request the withdrawal.');
    }
  });

  return (
    <View style={{ gap: 14 }} testID="partner-my-earnings">
      <T size={12.5} color={colors.muted}>{`${user?.name || 'Your'} share of NIVASA’s earnings from the vendors you added. The platform owner sets the share per vendor and pays your withdrawals.`}</T>
      <PCard>
        <View style={styles.stats}>
          <Stat label="Available to withdraw" value={money(w.availablePaise)} tone={colors.green} testID="partner-my-earnings-available" />
          <Stat label="Balance" value={money(w.balancePaise)} foot={w.requestedPaise ? `${money(w.requestedPaise)} requested` : 'Earned − paid out'} testID="partner-my-earnings-balance" />
        </View>
        <View style={styles.stats}>
          <Stat label="Earned in total" value={money(w.earnedPaise)} foot={plural(w.paidJobs, 'paid job')} testID="partner-my-earnings-earned" />
          <Stat label="Paid out" value={money(w.paidOutPaise)} testID="partner-my-earnings-paid" />
        </View>
      </PCard>

      {open ? (
        <Hint tone="amber" icon="time-outline">{`Withdrawal of ${money(open.amountPaise)} is waiting for the owner. Requested ${formatDateTime(open.createdAt)} to ${payToLabel(open.payTo)}. It leaves your balance once the owner marks it paid.`}</Hint>
      ) : null}

      {form ? (
        <PCard testID="partner-my-earnings-withdraw-form">
          <T weight="extrabold" size={15} color={colors.navy}>
            Withdraw earnings
          </T>
          <T size={12} color={colors.muted}>{`Available: ${money(w.availablePaise)}. The owner sends the money to you and marks the request paid.`}</T>
          <Field label="Amount (₹)" prefix="₹" value={form.amount} onChangeText={set('amount')} keyboardType="decimal-pad" maxLength={12} placeholder="500" error={errors.amount || errors.amountPaise} hint={`Up to ${money(w.availablePaise)}`} testID="partner-my-earnings-amount" />
          <T weight="bold" size={12.5} color="#1e293b">
            Pay me by
          </T>
          <PillToggle
            options={[
              { value: 'upi', label: 'UPI' },
              { value: 'bank', label: 'Bank transfer' },
            ]}
            value={form.method}
            onChange={(m) => (setForm((f) => ({ ...f, method: m })), setErrors({}))}
          />
          {form.method === 'upi' ? (
            <Field label="UPI ID" value={form.upiId} onChangeText={set('upiId')} autoCapitalize="none" autoCorrect={false} maxLength={100} placeholder="name@okaxis" error={errors.upiId} testID="partner-my-earnings-upi" />
          ) : (
            <>
              <Field label="Account holder" value={form.accountHolder} onChangeText={set('accountHolder')} autoCapitalize="words" maxLength={120} placeholder="As the bank has it" error={errors.accountHolder} />
              <Field label="Account number" value={form.accountNumber} onChangeText={set('accountNumber')} keyboardType="number-pad" maxLength={22} placeholder="9 to 18 digits" autoCorrect={false} error={errors.accountNumber} />
              <Field label="IFSC" value={form.ifsc} onChangeText={(v) => set('ifsc')(v.toUpperCase())} autoCapitalize="characters" autoCorrect={false} maxLength={11} placeholder="SBIN0001234" error={errors.ifsc} />
            </>
          )}
          <Field label="Note to the owner (optional)" value={form.note} onChangeText={set('note')} maxLength={300} placeholder="e.g. November earnings" error={errors.note} />
          <T size={11.5} color={colors.muted}>
            The account number is stored encrypted and only the platform owner sees it, to make the transfer.
          </T>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Cancel" variant="alt" disabled={busy} onPress={() => (setForm(null), setErrors({}))} style={{ flex: 1 }} />
            <Button title="Request withdrawal" icon="paper-plane-outline" variant="brand" loading={busy} onPress={submit} style={{ flex: 1.4 }} testID="partner-my-earnings-withdraw-submit" />
          </View>
        </PCard>
      ) : (
        <View style={{ gap: 6 }}>
          <Button title="Withdraw" icon="cash-outline" disabled={Boolean(blocked)} onPress={() => setForm(emptyWithdrawal())} testID="partner-my-earnings-withdraw-open" />
          {blocked && !open ? (
            <T size={11.5} color={colors.muted} style={{ textAlign: 'center' }}>
              {blocked}
            </T>
          ) : null}
        </View>
      )}

      <Chips
        options={[
          { value: 'jobs', label: `Paid jobs (${items.length})` },
          { value: 'withdrawals', label: `Withdrawals (${withdrawals.length})` },
          { value: 'vendors', label: `My vendors (${vendors.length})` },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'jobs' ? (
        items.length ? (
          <View style={{ gap: 10 }} testID="partner-my-earnings-jobs">
            {items.map((r) => (
              <PCard key={r._id} onPress={openVendor(r.vendor?._id)}>
                <CardHead title={r.title} right={<T weight="extrabold" size={14} color={colors.green} style={{ flexShrink: 0 }}>{money(r.sharePaise)}</T>} lines={[`${r.vendor?.name || 'Vendor'} · paid ${formatDate(r.paidAt)}`, `NIVASA net ${money(r.netToPlatformPaise)} · your ${r.sharePercent}%`]} />
              </PCard>
            ))}
          </View>
        ) : (
          <EmptyCard title="No paid jobs yet" message="When a vendor you added gets paid and the owner has set your share, it shows here." />
        )
      ) : null}

      {tab === 'withdrawals' ? (
        withdrawals.length ? (
          <View style={{ gap: 10 }} testID="partner-my-earnings-withdrawals">
            {withdrawals.map((r) => (
              <PCard key={r._id}>
                <CardHead title={money(r.amountPaise)} right={<Badge label={WITHDRAWAL_STATUS[r.status]?.[0] || r.status} tone={WITHDRAWAL_STATUS[r.status]?.[1] || 'neutral'} />} lines={[`Requested ${formatDateTime(r.createdAt)}`, payToLabel(r.payTo), r.reference ? `Ref ${r.reference}` : r.decisionNote]} />
              </PCard>
            ))}
          </View>
        ) : (
          <EmptyCard title="No withdrawals yet" />
        )
      ) : null}

      {tab === 'vendors' ? (
        vendors.length ? (
          <View style={{ gap: 10 }} testID="partner-my-earnings-vendors">
            {vendors.map((r) => (
              <PCard key={r._id} onPress={openVendor(r._id)}>
                <CardHead title={r.businessName || r.name || 'Vendor'} right={<Badge status={r.kycStatus || 'not_submitted'} />} chevron={Boolean(openVendor(r._id))} lines={[r.sharePercent > 0 ? `Your share of NIVASA net: ${r.sharePercent}%` : 'Your share of NIVASA net: not set yet']} />
              </PCard>
            ))}
          </View>
        ) : (
          <EmptyCard title="You haven’t added vendors yet" />
        )
      ) : null}

      <SectionTitle title="How it works" />
      <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
        Example: a ₹1,000 job with 20% commission (₹200) and a 50% member discount (₹100) leaves NIVASA ₹100. With a 50% share you earn ₹50. Your share is fixed when the payment is recorded; if a payment is refunded, its share is removed.
      </T>
    </View>
  );
}

function EmptyCard({ title, message }) {
  return (
    <PCard>
      <T weight="bold" size={13.5} color={colors.text}>
        {title}
      </T>
      {message ? (
        <T size={12} color={colors.muted}>
          {message}
        </T>
      ) : null}
    </PCard>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2, backgroundColor: colors.bg, borderRadius: 12, padding: 10 },
});
