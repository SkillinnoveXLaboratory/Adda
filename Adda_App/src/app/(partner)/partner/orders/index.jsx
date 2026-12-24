import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, Chips, EmptyState, KeyValue, T, TextLink } from '../../../../components/ui';
import { ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { absoluteUrl } from '../../../../lib/api';
import { formatDateTime, money } from '../../../../lib/format';
import { formatPercent, netOf, ORDER_PAYMENT_STATUS, ORDER_STATUS, plural, rememberItems } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const STATUS_FILTERS = [{ value: '', label: 'All statuses' }, ...Object.entries(ORDER_STATUS).map(([value, [label]]) => ({ value, label }))];
const PAYMENT_FILTERS = [{ value: '', label: 'Any payment' }, ...Object.entries(ORDER_PAYMENT_STATUS).map(([value, [label]]) => ({ value, label }))];
const tag = (s, map) => <Badge tone={map[s]?.[1] || 'neutral'} label={map[s]?.[0] || s} />;

/**
 * Product orders (Master Admin → Product orders, permission orders.view). Every vendor product order with its price
 * snapshot, payment and settlement. GET /platform/product-orders (?vendorId from a vendor page). Tap an order for the
 * detail (Master Admin's drawer); "Retry refund" there needs vendors.manage, like Master Admin.
 */
export default function PartnerOrders() {
  const params = useLocalSearchParams();
  const [vendorId, setVendorId] = useState(typeof params.vendorId === 'string' ? params.vendorId : '');
  const [status, setStatus] = useState('');
  const [payment, setPayment] = useState('');
  const list = usePagedList('/platform/product-orders', { vendorId, status, payment });
  useEffect(() => rememberItems('orders', list.items), [list.items]);
  const t = list.data?.totals || {};
  const net = netOf(t.netToPlatformPaise ?? 0, Boolean(vendorId));
  const filtered = Boolean(status || payment);
  const vendorName = list.items[0]?.vendor?.name || 'Selected vendor';

  return (
    <PartnerScreen area="orders" title="Product orders" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        Members’ orders of vendor products: delivery status, payment (cash on delivery or online through Cashfree) and what each paid order settles to.
      </T>
      {vendorId ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} testID="partner-orders-vendor-filter">
          <Badge tone="info" label={`Vendor: ${vendorName}`} />
          <TextLink title="Show all vendors" onPress={() => setVendorId('')} size={12} />
        </View>
      ) : null}
      {list.data ? (
        <PCard testID="partner-orders-totals">
          <T weight="bold" size={14} color={colors.navy}>
            Totals
          </T>
          <KeyValue label="Collected" value={money(t.cashCollectedPaise || 0)} />
          <T size={11.5} color={colors.muted}>{`${plural(t.paidBookings || 0, 'paid order')} · cash or online`}</T>
          <KeyValue label="Commission" value={money(t.commissionPaise || 0)} />
          <KeyValue label="Member discounts" value={money(t.memberDiscountsPaise || 0)} />
          <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} strong />
          <T size={11.5} color={colors.muted}>
            {net.caption}
          </T>
          <KeyValue label="Vendor earnings" value={money(t.vendorEarningsPaise || 0)} />
          <T size={11.5} color={colors.muted}>
            Collected − NIVASA net (incl. delivery)
          </T>
        </PCard>
      ) : null}
      <ListFilters filters={STATUS_FILTERS} value={status} onChange={setStatus} />
      <Chips options={PAYMENT_FILTERS} value={payment} onChange={setPayment} />
      {filtered ? <Button title="Clear filters" variant="ghost" small icon="close" onPress={() => (setStatus(''), setPayment(''))} testID="partner-orders-clear" /> : null}
      <PagedList
        list={list}
        empty={<EmptyState icon="bag-handle-outline" title={filtered || vendorId ? 'No orders match' : 'No product orders yet'} message={filtered ? 'Try other filters.' : 'Orders appear here when members buy a vendor’s product in the app.'} />}
        renderItem={(o) => {
          const n = o.settlement ? netOf(o.settlement.netToPlatformPaise) : null;
          return (
            <PCard onPress={() => router.push(`/partner/orders/${o._id}`)} testID={`partner-order-${o.orderNumber}`}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                {o.product?.photoUrl ? <Image source={{ uri: absoluteUrl(o.product.photoUrl) }} style={styles.thumb} accessibilityIgnoresInvertColors /> : <View style={[styles.thumb, styles.thumbEmpty]}><Ionicons name="cube-outline" size={18} color={colors.subtle} /></View>}
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
                    {o.product?.title || 'Product'}
                  </T>
                  <T size={12} color={colors.muted} numberOfLines={1}>{`${o.orderNumber} · ${formatDateTime(o.createdAt)}`}</T>
                  <T size={12} color={colors.muted} numberOfLines={2}>{`Qty ${o.quantity}${o.product?.unit ? ` × ${o.product.unit}` : ''} · ${o.fulfilment === 'pickup' ? 'Pickup' : 'Delivery'}${vendorId ? '' : ` · ${o.vendor?.name || 'Vendor'}`}`}</T>
                  <T size={12} color={colors.muted} numberOfLines={1}>{`${o.customer?.name || 'Member'}${o.customer?.phone ? ` · ${o.customer.phone}` : ''}`}</T>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.subtle} style={{ marginTop: 2 }} />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {tag(o.status, ORDER_STATUS)}
                <Badge tone="neutral" label={o.paymentMethod === 'cod' ? 'COD' : 'Online'} />
                {tag(o.payment?.status, ORDER_PAYMENT_STATUS)}
              </View>
              <KeyValue label="Payable" value={money(o.payablePaise)} strong />
              <KeyValue label={`Commission (${formatPercent(o.commissionPercent)})`} value={money(o.settlement?.commissionPaise ?? o.commissionPaise)} />
              {n ? <KeyValue label="NIVASA net" value={n.text} valueColor={n.color} /> : null}
              {o.settlement ? <KeyValue label="Vendor earnings" value={money(o.settlement.vendorEarningsPaise)} /> : null}
            </PCard>
          );
        }}
      />
      {list.data ? (
        <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
          {`Totals cover paid orders${filtered || vendorId ? ' matching the filters' : ''} (${(t.paidBookings || 0).toLocaleString('en-IN')}). Cash-on-delivery orders are settled when delivered; online orders when Cashfree confirms the payment, with the vendor’s share split to their Cashfree account. Prices and rates are the ones in force when the member ordered.`}
        </T>
      ) : null}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  thumb: { width: 48, height: 48, borderRadius: 12, backgroundColor: colors.divider },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
});
