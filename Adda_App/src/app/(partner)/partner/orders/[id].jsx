import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, EmptyState, Hint, KeyValue, T } from '../../../../components/ui';
import { ActionRow, confirmThen, KVBlock, PartnerScreen, PCard, usePartnerAction } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { absoluteUrl, api } from '../../../../lib/api';
import { formatDateTime, money } from '../../../../lib/format';
import { canRetryRefund, formatPercent, netOf, ORDER_METHOD, ORDER_PAYMENT_STATUS, ORDER_STATUS, recallItem, updateRemembered } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const tag = (s, map) => <Badge tone={map[s]?.[1] || 'neutral'} label={map[s]?.[0] || s} />;

/**
 * One product order (Master Admin → Product orders → order drawer, permission orders.view): product, customer, price,
 * settlement and timeline. "Retry refund" (POST /platform/product-orders/:id/refund-retry) needs vendors.manage, as in
 * Master Admin. The API has no GET-one route, so the order comes from the list screen.
 */
export default function PartnerOrder() {
  const { id } = useLocalSearchParams();
  const { canManage, canView } = useAuth();
  const [o, setO] = useState(() => recallItem('orders', id));
  const canRefund = canManage('vendors');
  const [retry, retrying] = usePartnerAction(() => api(`/platform/product-orders/${id}/refund-retry`, { method: 'POST' }), {
    success: (r) => (r?.payment?.status === 'refunded' ? 'Refund confirmed' : 'Refund requested again — Cashfree will confirm it shortly'),
    onDone: (r) => {
      if (r?._id) {
        updateRemembered('orders', r);
        setO((x) => ({ ...x, ...r }));
      }
    },
  });

  if (!o) {
    return (
      <PartnerScreen area="orders" title="Order" fallback="/partner/orders">
        <EmptyState icon="bag-handle-outline" title="Open this order from the list" message="Order details are shown from the Product orders list. Go back and tap the order again." action="Product orders" onAction={() => router.replace('/partner/orders')} />
      </PartnerScreen>
    );
  }
  const s = o.settlement;
  const net = s ? netOf(s.netToPlatformPaise) : null;
  const pendingRefund = canRetryRefund(o);
  const priceRows = [
    ['Vendor price', `${money(o.vendorUnitPaise)} × ${o.quantity}`, money(o.vendorTotalPaise)],
    [`Commission (${formatPercent(o.commissionPercent)})`, null, money(o.commissionPaise)],
    ['Member price', `${money(o.memberUnitPaise)} × ${o.quantity}`, money(o.memberTotalPaise)],
    o.discountPaise ? ['Member discount', null, `−${money(o.discountPaise)}`] : null,
    o.walletPaise ? ['Member wallet', null, `−${money(o.walletPaise)}`] : null,
    o.deliveryChargePaise ? ['Delivery charge (to the vendor)', null, money(o.deliveryChargePaise)] : null,
  ].filter(Boolean);

  return (
    <PartnerScreen area="orders" title={`Order ${o.orderNumber}`} fallback="/partner/orders">
      <View style={{ gap: 12 }} testID="partner-order-detail">
        <PCard>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            {o.product?.photoUrl ? <Image source={{ uri: absoluteUrl(o.product.photoUrl) }} style={styles.photo} accessibilityIgnoresInvertColors /> : <View style={[styles.photo, styles.photoEmpty]}><Ionicons name="cube-outline" size={22} color={colors.subtle} /></View>}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <T weight="bold" size={15} color={colors.navy} numberOfLines={2}>
                {o.product?.title || 'Product'}
              </T>
              <T size={12} color={colors.muted} numberOfLines={2}>{`${o.quantity} × ${o.product?.unit || 'unit'} · ${o.shopName || o.vendor?.name || 'Shop'}`}</T>
              <T size={12} color={colors.muted}>{`Placed ${formatDateTime(o.createdAt)}`}</T>
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {tag(o.status, ORDER_STATUS)}
            {tag(o.payment?.status, ORDER_PAYMENT_STATUS)}
            <Badge tone="neutral" label={ORDER_METHOD[o.paymentMethod] || o.paymentMethod} />
          </View>
        </PCard>
        {pendingRefund ? <Hint tone="amber" icon="alert-circle-outline">{`Refund not finished. The order was cancelled after an online payment and the refund hasn’t been confirmed by Cashfree yet. ${canRefund ? 'Retry refund asks Cashfree again (it never refunds twice).' : 'Retrying it needs the “Vendors & KYC · manage” permission.'}`}</Hint> : null}
        {o.status === 'cancelled' ? <Hint icon="close-circle-outline">{`Cancelled by ${o.cancelledBy || 'unknown'}: ${o.cancelReason || 'No reason given.'}`}</Hint> : null}
        <KVBlock
          title="Order"
          rows={[
            ['Vendor', o.vendor?.name],
            ['Customer', [o.customer?.name, o.customer?.phone].filter(Boolean).join(' · ') || null],
            ['Fulfilment', o.fulfilment === 'pickup' ? 'Pickup from the shop' : 'Delivery'],
            o.fulfilment === 'pickup' ? ['Pickup address', o.pickupAddress] : ['Delivery address', o.address],
            ['Note from member', o.note],
            ['Paid', o.payment?.paidAt ? formatDateTime(o.payment.paidAt) : null],
            ['Refunded', o.payment?.refundedAt ? formatDateTime(o.payment.refundedAt) : null],
          ]}
        >
          {o.vendor?._id && canView('vendors') ? <Button title="Open vendor" variant="outline" small onPress={() => router.push(`/partner/vendors/${o.vendor._id}`)} testID="partner-order-vendor" /> : null}
        </KVBlock>
        <PCard testID="partner-order-price">
          <T weight="bold" size={14} color={colors.navy}>
            Price
          </T>
          {priceRows.map(([k, sub, v]) => (
            <View key={k} style={styles.priceRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size={13} color={colors.muted}>
                  {k}
                </T>
                {sub ? (
                  <T size={11.5} color={colors.subtle}>
                    {sub}
                  </T>
                ) : null}
              </View>
              <T weight="bold" size={13} color={colors.text}>
                {v}
              </T>
            </View>
          ))}
          <View style={[styles.priceRow, styles.total]}>
            <T weight="bold" size={13} color={colors.text} style={{ flex: 1 }}>
              Payable
            </T>
            <T weight="extrabold" size={15} color={colors.navy}>
              {money(o.payablePaise)}
            </T>
          </View>
        </PCard>
        <PCard testID="partner-order-settlement">
          <T weight="bold" size={14} color={colors.navy}>
            Settlement
          </T>
          {s ? (
            <>
              <KeyValue label="Collected" value={money(s.cashPaise)} />
              <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
              <KeyValue label="Vendor earnings" value={money(s.vendorEarningsPaise)} />
            </>
          ) : (
            <T size={12.5} color={colors.muted}>
              Not paid yet — fixed when the online payment is confirmed, or when a cash-on-delivery order is delivered.
            </T>
          )}
        </PCard>
        <PCard testID="partner-order-timeline">
          <T weight="bold" size={14} color={colors.navy}>
            Timeline
          </T>
          {o.timeline?.length ? (
            o.timeline.map((e, i) => (
              <View key={`${e.status}-${i}`} style={{ flexDirection: 'row', gap: 10 }}>
                <View style={[styles.dot, { backgroundColor: e.status === 'cancelled' ? colors.danger : i === o.timeline.length - 1 ? colors.navy : colors.subtle }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T weight="bold" size={13}>
                    {ORDER_STATUS[e.status]?.[0] || e.status}
                  </T>
                  <T size={11.5} color={colors.muted}>
                    {formatDateTime(e.at)}
                  </T>
                  {e.note ? (
                    <T size={12} color={colors.textSoft}>
                      {e.note}
                    </T>
                  ) : null}
                </View>
              </View>
            ))
          ) : (
            <T size={12.5} color={colors.muted}>
              No status changes yet.
            </T>
          )}
        </PCard>
        {pendingRefund && canRefund ? (
          <ActionRow>
            <Button
              key="refund"
              title="Retry refund"
              icon="refresh"
              variant="outline"
              loading={retrying}
              style={{ flex: 1 }}
              onPress={() => confirmThen({ title: `Retry refund for ${o.orderNumber}?`, message: `Asks Cashfree to refund ${money(o.payment?.amountPaise ?? o.payablePaise)} to the member (or checks the refund already started). A refund is never applied twice.`, confirmText: 'Retry refund' }, retry)}
              testID="partner-order-refund-retry"
            />
          </ActionRow>
        ) : null}
      </View>
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  photo: { width: 60, height: 60, borderRadius: 12, backgroundColor: colors.divider },
  photoEmpty: { alignItems: 'center', justifyContent: 'center' },
  priceRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  total: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
});
