import { useState } from 'react';
import { Image, Linking, Platform, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { CodeInput } from '../../../components/CodeInput';
import { AsyncView, Badge, Button, Card, DetailHeader, Hint, KeyValue, LoadingList, Screen, SectionTitle, T } from '../../../components/ui';
import { useToast } from '../../../context/toast';
import { useAction, useApi } from '../../../hooks/useApi';
import { useCountdown } from '../../../hooks/useCountdown';
import { api } from '../../../lib/api';
import { confirm } from '../../../lib/dialog';
import { DELIVERY_STATUS, DELIVERY_STEP, DELIVERY_TONE } from '../../../lib/delivery';
import { formatDateTime, money } from '../../../lib/format';
import { colors } from '../../../theme';

/**
 * One assigned order for the delivery partner: customer, address (opens maps), what to collect, the next step,
 * and the hand-over — the 6-digit code emailed to the customer completes the delivery (skills/delivery-partners).
 */
export default function DeliveryOrder() {
  const { id } = useLocalSearchParams();
  const order = useApi(`/delivery/orders/${id}`);
  return (
    <Screen header={<DetailHeader title={order.data?.orderNumber || 'Delivery'} fallback="/deliveries" />} refreshing={order.refreshing} onRefresh={order.refresh}>
      <AsyncView state={order} skeleton={<LoadingList rows={3} card={110} />}>
        {(o) => <Body o={o} onChanged={(next) => (next ? order.setData(next) : order.reload())} />}
      </AsyncView>
    </Screen>
  );
}

function Body({ o, onChanged }) {
  const toast = useToast();
  const [challenge, setChallenge] = useState(null); // { challengeId, email }
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState(null);
  const [left, setLeft] = useCountdown(0);
  const phone = o.customer?.phone;
  const tel = phone ? `tel:${/^\d{10}$/.test(phone) ? `+91${phone}` : phone}` : null;
  const mapUrl = o.address ? (Platform.OS === 'ios' ? `http://maps.apple.com/?q=${encodeURIComponent(o.address)}` : `geo:0,0?q=${encodeURIComponent(o.address)}`) : null;

  const [step, stepping] = useAction(async (to) => {
    try {
      const next = await api(`/delivery/orders/${o._id}/status`, { method: 'POST', body: { status: to } });
      toast.success(DELIVERY_STATUS[next.status] || 'Updated');
      onChanged(next);
    } catch (err) {
      toast.error(err.message);
      if (err.status === 409) onChanged(null);
    }
  });

  const [sendCode, sending] = useAction(async () => {
    setCodeError(null);
    try {
      const r = await api(`/delivery/orders/${o._id}/otp`, { method: 'POST' });
      setChallenge({ challengeId: String(r.challengeId), email: r.email });
      setCode('');
      setLeft(r.resendInSeconds || 45);
      toast.success(`Code emailed to the customer (${r.email})`);
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [complete, completing] = useAction(async (value = code) => {
    if (!/^\d{6}$/.test(value)) return setCodeError('Enter the 6-digit code the customer tells you');
    if (o.collectPaise) {
      const ok = await confirm({ title: `Collected ${money(o.collectPaise)} in cash?`, message: 'Only complete the delivery after the customer has paid you in cash. It is recorded and can’t be undone.', confirmText: 'Yes, collected' });
      if (!ok) return;
    }
    setCodeError(null);
    try {
      const next = await api(`/delivery/orders/${o._id}/deliver`, { method: 'POST', body: { challengeId: challenge.challengeId, code: value } });
      toast.success(`Delivered · ${money(next.feePaise)} added to your wallet`);
      setChallenge(null);
      onChanged(next);
    } catch (err) {
      if (err.code === 'OTP_INCORRECT') setCodeError(err.message);
      else {
        toast.error(err.message);
        if (['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED'].includes(err.code)) setCode('');
        if (err.status === 409) onChanged(null);
      }
    }
  });

  return (
    <>
      <Card style={{ gap: 12 }}>
        <View style={styles.rowTop}>
          {o.photoUrl ? (
            <Image source={{ uri: o.photoUrl }} style={styles.thumb} accessibilityIgnoresInvertColors />
          ) : (
            <View style={[styles.thumb, styles.noThumb]}>
              <Ionicons name="cube-outline" size={28} color={colors.goldDark} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Badge label={DELIVERY_STATUS[o.status] || o.statusText} tone={DELIVERY_TONE[o.status] || 'neutral'} />
            <T weight="bold" size={14} numberOfLines={2}>
              {o.title}
            </T>
            <T size={12} color={colors.muted}>
              Qty {o.quantity}
              {o.unit ? ` × ${o.unit}` : ''} · from {o.shopName || 'the shop'}
            </T>
          </View>
        </View>
        {o.collectPaise ? (
          <Hint tone="amber" icon="cash-outline">{`Cash on delivery: collect ${money(o.collectPaise)} from the customer.`}</Hint>
        ) : o.status !== 'delivered' && o.status !== 'cancelled' ? (
          <Hint tone="green" icon="checkmark-circle-outline">
            Already paid — don’t collect any money.
          </Hint>
        ) : null}
      </Card>

      <SectionTitle title="Customer" />
      <Card style={{ gap: 10 }}>
        <View style={styles.rowTop}>
          <Ionicons name="person-circle-outline" size={34} color={colors.navy} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T weight="bold" size={14} numberOfLines={1}>
              {o.customer?.name || 'Customer'}
            </T>
            {phone ? (
              <T size={12} color={colors.muted} selectable>
                {/^\d{10}$/.test(phone) ? `+91 ${phone}` : phone}
              </T>
            ) : null}
          </View>
          {tel ? <Button small title="Call" icon="call-outline" variant="outline" onPress={() => Linking.openURL(tel).catch(() => toast.error('Calling is not available on this device'))} accessibilityLabel={`Call ${o.customer?.name || 'customer'}`} style={{ minHeight: 44 }} /> : null}
        </View>
        <View style={styles.rowTop}>
          <Ionicons name="location-outline" size={20} color={colors.goldDark} />
          <T size={13} color={colors.textSoft} style={{ flex: 1, minWidth: 0 }} selectable>
            {o.address || 'No address on the order'}
          </T>
          {mapUrl ? <Button small title="Map" icon="navigate-outline" variant="outline" onPress={() => Linking.openURL(mapUrl).catch(() => toast.error('No maps app found'))} accessibilityLabel="Open the address in maps" style={{ minHeight: 44 }} /> : null}
        </View>
        {o.note ? (
          <View style={styles.rowTop}>
            <Ionicons name="chatbox-ellipses-outline" size={18} color={colors.goldDark} />
            <T size={12.5} color={colors.textSoft} style={{ flex: 1, minWidth: 0 }}>
              {o.note}
            </T>
          </View>
        ) : null}
      </Card>

      {o.status === 'delivered' ? (
        <Card style={{ gap: 6 }}>
          <KeyValue label="Delivered" value={formatDateTime(o.deliveredAt)} />
          <KeyValue label="You earned" value={money(o.feePaise)} strong valueColor={colors.green} />
        </Card>
      ) : o.status === 'cancelled' ? (
        <Hint tone="coral" icon="close-circle-outline">
          This order was cancelled. Nothing to deliver.
        </Hint>
      ) : (
        <>
          <SectionTitle title="Next step" />
          <View style={{ gap: 10 }}>
            {['placed', 'confirmed'].includes(o.status) ? (
              <Hint icon="time-outline">The shop is still preparing this order. You can pick it up once it is packed.</Hint>
            ) : null}
            {(o.nextStatuses || []).map((s) => (
              <Button key={s} title={DELIVERY_STEP[s] || s} icon="arrow-forward" variant={o.canDeliver ? 'outline' : 'primary'} loading={stepping} disabled={stepping} onPress={() => step(s)} />
            ))}
            {o.canDeliver ? (
              <Card style={{ gap: 12 }} testID="delivery-handover">
                <T weight="extrabold" size={14} color={colors.navy}>
                  Hand over the order
                </T>
                {!challenge ? (
                  <>
                    <T size={12.5} color={colors.textSoft}>
                      At the door, send the customer a code. They get it by email and tell it to you after they receive the order.
                    </T>
                    <Button title="Send code to customer" icon="mail-outline" loading={sending} onPress={sendCode} testID="delivery-send-code" />
                  </>
                ) : (
                  <>
                    <T size={12.5} color={colors.textSoft}>
                      Code sent to {challenge.email}. Ask the customer for it and enter it here.
                    </T>
                    <CodeInput value={code} onChange={(v) => (setCode(v), setCodeError(null))} error={codeError} label="Customer code" testID="delivery-code" />
                    <Button title={`Complete delivery · +${money(o.feePaise)}`} icon="checkmark-done" loading={completing} onPress={() => complete()} testID="delivery-complete" />
                    {left > 0 ? (
                      <T size={12} color={colors.muted} style={{ textAlign: 'center' }}>
                        Send again in {left}s
                      </T>
                    ) : (
                      <Button title="Send a new code" variant="alt" icon="refresh" loading={sending} onPress={sendCode} />
                    )}
                  </>
                )}
              </Card>
            ) : null}
          </View>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumb: { width: 64, height: 64, borderRadius: 12, backgroundColor: '#f1f5f9' },
  noThumb: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldLight },
});
