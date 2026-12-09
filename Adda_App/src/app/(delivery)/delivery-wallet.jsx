import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AsyncView, Badge, Button, Card, DetailHeader, Field, Hint, LoadingList, PillToggle, Screen, SectionTitle, T } from '../../components/ui';
import { useToast } from '../../context/toast';
import { useAction, useApi } from '../../hooks/useApi';
import { api } from '../../lib/api';
import { formatDateTime, money } from '../../lib/format';
import { emptyWithdrawal, payToLabel, WITHDRAWAL_STATUS, withdrawalPayload } from '../../lib/withdrawal';
import { colors } from '../../theme';

/**
 * Delivery partner wallet (skills/delivery-partners): fee per delivered order, withdrawals to UPI or bank. The
 * request goes to the shop, which pays outside NIVASA and marks it paid with the reference.
 */
export default function DeliveryWallet() {
  const wallet = useApi('/delivery/wallet');
  return (
    <Screen header={<DetailHeader title="My wallet" fallback="/deliveries" />} refreshing={wallet.refreshing} onRefresh={wallet.refresh}>
      <AsyncView state={wallet} skeleton={<LoadingList rows={3} card={90} />}>
        {(d) => <WalletBody d={d} onChanged={wallet.reload} />}
      </AsyncView>
    </Screen>
  );
}

function Stat({ label, value, tone }) {
  return (
    <View style={styles.stat}>
      <T size={11} weight="bold" color={colors.muted}>
        {label}
      </T>
      <T size={17} weight="extrabold" color={tone || colors.navy}>
        {value}
      </T>
    </View>
  );
}

function WalletBody({ d, onChanged }) {
  const toast = useToast();
  const w = d.wallet;
  const open = d.withdrawals.find((x) => x.status === 'requested');
  const [form, setForm] = useState(null); // null = closed
  const [errors, setErrors] = useState({});
  const set = (k) => (v) => (setForm((f) => ({ ...f, [k]: v })), setErrors((e) => ({ ...e, [k]: null })));

  const [submit, busy] = useAction(async () => {
    const { errors: errs, body } = withdrawalPayload(form, w.availablePaise);
    setErrors(errs);
    if (!body) return;
    try {
      await api('/delivery/wallet/withdrawals', { method: 'POST', body });
      toast.success('Withdrawal requested. The shop will pay you and mark it paid.');
      setForm(null);
      onChanged();
    } catch (err) {
      if (err.details?.length) setErrors(Object.fromEntries(err.details.map((x) => [String(x.path || '').split('.')[0], x.message])));
      else toast.error(err.message);
    }
  });

  return (
    <>
      <Card style={{ gap: 12 }}>
        <View style={styles.stats}>
          <Stat label="Available" value={money(w.availablePaise)} tone={colors.green} />
          <Stat label="Earned" value={money(w.earnedPaise)} />
          <Stat label="Paid out" value={money(w.paidOutPaise)} />
        </View>
        <T size={11.5} color={colors.muted}>
          {w.deliveries} deliver{w.deliveries === 1 ? 'y' : 'ies'} completed. The shop pays your withdrawals directly to your UPI or bank account.
        </T>
      </Card>

      {open ? (
        <Hint tone="amber" icon="time-outline">{`${money(open.amountPaise)} requested ${formatDateTime(open.createdAt)} to ${payToLabel(open.payTo)} — waiting for the shop to pay.`}</Hint>
      ) : form ? (
        <Card style={{ gap: 12 }} testID="withdraw-form">
          <T weight="extrabold" size={14} color={colors.navy}>
            Withdraw
          </T>
          <Field label="Amount (₹)" value={form.amount} onChangeText={set('amount')} keyboardType="decimal-pad" maxLength={10} placeholder={(w.availablePaise / 100).toFixed(2)} error={errors.amount} hint={`Up to ${money(w.availablePaise)}`} />
          <PillToggle
            options={[
              { value: 'upi', label: 'UPI' },
              { value: 'bank', label: 'Bank account' },
            ]}
            value={form.method}
            onChange={(m) => (setForm((f) => ({ ...f, method: m })), setErrors({}))}
          />
          {form.method === 'upi' ? (
            <Field label="UPI ID" value={form.upiId} onChangeText={set('upiId')} autoCapitalize="none" autoCorrect={false} maxLength={100} placeholder="name@okaxis" error={errors.upiId} />
          ) : (
            <>
              <Field label="Account holder" value={form.accountHolder} onChangeText={set('accountHolder')} autoCapitalize="words" maxLength={120} placeholder="As the bank has it" error={errors.accountHolder} />
              <Field label="Account number" value={form.accountNumber} onChangeText={set('accountNumber')} keyboardType="number-pad" maxLength={22} placeholder="9 to 18 digits" error={errors.accountNumber} />
              <Field label="IFSC" value={form.ifsc} onChangeText={(v) => set('ifsc')(v.toUpperCase())} autoCapitalize="characters" autoCorrect={false} maxLength={11} placeholder="SBIN0001234" error={errors.ifsc} />
            </>
          )}
          <Field label="Note to the shop (optional)" value={form.note} onChangeText={set('note')} maxLength={300} placeholder="e.g. This week’s deliveries" />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Cancel" variant="alt" disabled={busy} onPress={() => (setForm(null), setErrors({}))} style={{ flex: 1 }} />
            <Button title="Request" icon="paper-plane-outline" loading={busy} onPress={submit} style={{ flex: 1 }} testID="withdraw-submit" />
          </View>
        </Card>
      ) : (
        <Button title="Withdraw money" icon="cash-outline" disabled={w.availablePaise < 100} onPress={() => setForm(emptyWithdrawal())} testID="withdraw-open" />
      )}

      <SectionTitle title="Withdrawals" />
      {d.withdrawals.length ? (
        <Card style={{ gap: 12 }}>
          {d.withdrawals.map((x) => (
            <View key={x._id} style={styles.line}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T weight="bold" size={13}>
                  {money(x.amountPaise)}
                </T>
                <T size={11.5} color={colors.muted} numberOfLines={1}>
                  {payToLabel(x.payTo)} · {formatDateTime(x.createdAt)}
                </T>
                {x.reference || x.decisionNote ? (
                  <T size={11.5} color={colors.textSoft}>
                    {x.reference ? `Ref ${x.reference}` : x.decisionNote}
                  </T>
                ) : null}
              </View>
              <Badge label={WITHDRAWAL_STATUS[x.status]?.[0] || x.status} tone={WITHDRAWAL_STATUS[x.status]?.[1] || 'neutral'} />
            </View>
          ))}
        </Card>
      ) : (
        <T size={12.5} color={colors.muted}>
          No withdrawals yet.
        </T>
      )}

      <SectionTitle title="Recent deliveries" />
      {d.items.length ? (
        <Card style={{ gap: 10 }}>
          {d.items.map((x) => (
            <View key={x._id} style={styles.line}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T weight="semibold" size={12.5} numberOfLines={1}>
                  {x.orderNumber} · {x.title}
                </T>
                <T size={11.5} color={colors.muted}>
                  {formatDateTime(x.deliveredAt)}
                </T>
              </View>
              <T weight="bold" size={13} color={colors.green}>
                +{money(x.feePaise)}
              </T>
            </View>
          ))}
        </Card>
      ) : (
        <T size={12.5} color={colors.muted}>
          Delivered orders show here with what you earned.
        </T>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2, backgroundColor: colors.bg, borderRadius: 12, padding: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
