import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, Chips, EmptyState, Hint, KeyValue, T, TextLink } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { formatDate, formatDateTime, money } from '../../../../lib/format';
import { formatPercent, moneyOr, netOf, plural } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const STATUSES = [
  { value: '', label: 'All statuses' },
  { value: 'requested', label: 'Requested' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'completed', label: 'Completed' },
  { value: 'declined', label: 'Declined' },
  { value: 'cancelled', label: 'Cancelled' },
];
const PAID = [
  { value: '', label: 'Paid & unpaid' },
  { value: 'true', label: 'Paid' },
  { value: 'false', label: 'Unpaid' },
];
// Unpaid-only view: no paid bookings match, so every settlement total is zero (the API's totals ignore paid=false).
const NO_TOTALS = { paidBookings: 0, cashCollectedPaise: 0, memberDiscountsPaise: 0, commissionPaise: 0, netToPlatformPaise: 0, vendorEarningsPaise: 0 };
/** Commission on the booking: fixed when booked for a listed price; for "price on request" it is known only once paid. */
const commissionOf = (b) => b.commissionPaise ?? (b.payment?.status === 'paid' ? b.payment.commissionPaise : null);

/**
 * Service bookings (Master Admin → Service bookings, permission service_bookings.view — view only, no actions there either).
 * Every vendor service booking with its price snapshot and settlement. GET /platform/service-bookings (?vendorId from a vendor page).
 */
export default function PartnerServiceBookings() {
  const params = useLocalSearchParams();
  const { canView } = useAuth();
  const [vendorId, setVendorId] = useState(typeof params.vendorId === 'string' ? params.vendorId : '');
  const [status, setStatus] = useState('');
  const [paid, setPaid] = useState('');
  const list = usePagedList('/platform/service-bookings', { vendorId, status, paid });
  const filtered = Boolean(status || paid);
  const totals = paid === 'false' ? NO_TOTALS : list.data?.totals;
  const vendorName = list.items[0]?.vendor?.name || 'Selected vendor';
  const canSeeVendors = canView('vendors');

  return (
    <PartnerScreen area="service_bookings" title="Service bookings" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        Members’ bookings of vendor services, and what each paid booking settles to. Vendors collect cash in person and record it; no online payment is taken.
      </T>
      {vendorId ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} testID="partner-service-bookings-vendor-filter">
          <Badge tone="info" label={`Vendor: ${vendorName}`} />
          <TextLink title="Show all vendors" onPress={() => setVendorId('')} size={12} />
        </View>
      ) : null}
      <SettlementTotals totals={totals} vendorScope={Boolean(vendorId)} loading={list.loading && !list.data} />
      <Hint>{`Member price = vendor price + NIVASA commission (the vendor’s commission %). If the member applied the discount, payable = member price − discount (the vendor’s discount % of the commission). When the vendor records the cash: NIVASA net = commission − discount, and vendor earned = cash − NIVASA net. Vendors collect the cash, so a positive net is what the vendor owes NIVASA. Totals cover paid bookings only${filtered || vendorId ? ', for the filters below' : ''}.`}</Hint>
      <ListFilters filters={STATUSES} value={status} onChange={setStatus} />
      <Chips options={PAID} value={paid} onChange={setPaid} />
      {filtered ? <Button title="Clear filters" variant="ghost" small icon="close" onPress={() => (setStatus(''), setPaid(''))} testID="partner-service-bookings-clear" /> : null}
      <PagedList
        list={list}
        empty={<EmptyState icon="calendar-outline" title={filtered || vendorId ? 'No bookings match' : 'No service bookings yet'} message={filtered ? 'Try other filters.' : 'Bookings appear here when members book a vendor’s service in the app.'} />}
        renderItem={(b) => {
          const isPaid = b.payment?.status === 'paid';
          const net = netOf(isPaid ? b.payment.netToPlatformPaise : null);
          return (
            <PCard testID={`partner-service-booking-${b._id}`}>
              <CardHead title={b.offerTitle} right={<Badge status={b.status} />} lines={[`${b.customer?.name || 'Member'} · ${formatDate(b.preferredDate)}`, vendorId ? null : `Vendor: ${b.vendor?.name || 'Unnamed'}`]} />
              {!vendorId && b.vendor?._id ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                  <TextLink title="Only this vendor" size={12} onPress={() => setVendorId(String(b.vendor._id))} />
                  {canSeeVendors ? <TextLink title="Open vendor" size={12} onPress={() => router.push(`/partner/vendors/${b.vendor._id}`)} /> : null}
                </View>
              ) : null}
              <KeyValue label="Vendor price" value={moneyOr(b.vendorPricePaise, 'On request')} />
              <KeyValue label={`Commission (${formatPercent(b.commissionPercent)})`} value={moneyOr(commissionOf(b))} />
              <KeyValue label="Member price" value={moneyOr(b.memberPricePaise, 'On request')} />
              {b.discountPaise ? <KeyValue label="Discount" value={`−${money(b.discountPaise)}`} valueColor={colors.danger} /> : null}
              <KeyValue label="Payable" value={moneyOr(b.payablePaise)} strong />
              {isPaid ? (
                <>
                  <KeyValue label="Cash received" value={`${money(b.payment.amountPaise)} · ${formatDateTime(b.payment.paidAt)}`} />
                  <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
                  <KeyValue label="Vendor earned" value={money(b.payment.vendorEarningsPaise)} />
                </>
              ) : (
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <T size={13} color={colors.muted}>
                    Cash received
                  </T>
                  <Badge tone="warning" label="Unpaid" />
                </View>
              )}
            </PCard>
          );
        }}
      />
      {list.data ? (
        <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
          {`Prices and rates are the ones in force when the member booked (the vendor’s rates are set on their page). Settlement figures are fixed when the vendor records the cash and never change. ${(paid === 'false' ? 0 : list.data.totals?.paidBookings || 0).toLocaleString('en-IN')} paid in this view.`}
        </T>
      ) : null}
    </PartnerScreen>
  );
}

/** Settlement totals for the paid bookings in view (same five figures as Master Admin's cards). */
function SettlementTotals({ totals, vendorScope, loading }) {
  if (loading) return null;
  const t = totals || {};
  const net = netOf(t.netToPlatformPaise ?? 0, vendorScope);
  return (
    <PCard testID="partner-service-bookings-totals">
      <T weight="bold" size={14} color={colors.navy}>
        Settlement
      </T>
      <KeyValue label="Cash collected" value={money(t.cashCollectedPaise)} />
      <T size={11.5} color={colors.muted}>{`${plural(t.paidBookings, 'paid booking')} · received by ${vendorScope ? 'the vendor' : 'vendors'}`}</T>
      <KeyValue label="Commission" value={money(t.commissionPaise)} />
      <KeyValue label="Member discounts" value={money(t.memberDiscountsPaise)} />
      <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} strong />
      <T size={11.5} color={colors.muted}>
        {net.caption}
      </T>
      <KeyValue label="Vendor earnings" value={money(t.vendorEarningsPaise)} />
    </PCard>
  );
}
