import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, Chips, Divider, EmptyState, ErrorState, Field, Hint, KeyValue, LoadingList, T, TextLink } from '../../../../components/ui';
import { PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { formatDate, formatDateTime, money } from '../../../../lib/format';
import { formatPercent, monthLabel, moneyOr, netOf, periodRange, PERIODS, plural, rangeError, vendorLabel } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

/**
 * Earnings (Master Admin → Earnings, permission earnings.view — a view-only area). NIVASA's commission on vendor services
 * and products, member discounts and wallets given back, NIVASA's net and what vendors earned. GET /platform/earnings
 * (?from&to India days, `to` inclusive; ?vendorId narrows to one vendor).
 */
export default function PartnerEarnings() {
  const params = useLocalSearchParams();
  const { canView } = useAuth();
  const canSeeVendors = canView('vendors');
  const [vendorId, setVendorId] = useState(typeof params.vendorId === 'string' ? params.vendorId : '');
  const [period, setPeriod] = useState('month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const range = periodRange(period, custom);
  const list = usePagedList('/platform/earnings', { from: range.from || '', to: range.to || '', vendorId });
  const d = list.data;
  const t = d?.totals;
  const vendorName = d?.topVendors?.find((r) => String(r.vendor?._id) === vendorId) ? vendorLabel(d.topVendors.find((r) => String(r.vendor._id) === vendorId).vendor) : d?.items?.[0]?.vendor?.name || 'Selected vendor';

  return (
    <PartnerScreen area="earnings" title="Earnings" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        NIVASA’s commission on vendor services and products, the member discounts given back, NIVASA’s net earnings and what vendors earned. Figures are fixed when the payment is recorded (cash or online).
      </T>
      <Chips options={PERIODS} value={period} onChange={setPeriod} />
      {period === 'custom' ? <CustomRange value={custom} onApply={setCustom} /> : null}
      {vendorId ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} testID="partner-earnings-vendor-filter">
          <Badge tone="info" label={`Vendor: ${vendorName}`} />
          <TextLink title="Show all vendors" onPress={() => setVendorId('')} size={12} />
        </View>
      ) : null}

      {list.loading && !d ? <LoadingList rows={4} card={120} /> : null}
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {d && t ? (
        <View style={{ gap: 14, opacity: list.loading ? 0.6 : 1 }}>
          <T size={11.5} color={colors.muted} testID="partner-earnings-range">
            {`${d.range?.from || d.range?.to ? `${d.range.from ? formatDate(d.range.from) : 'Start'} – ${d.range.to ? formatDate(d.range.to) : 'today'}` : 'All time'} · India time${vendorId ? ` · ${vendorName}` : ' · all vendors'}`}
          </T>
          <Totals t={t} breakdown={d.breakdown} />
          {d.breakdown ? <Breakdown breakdown={d.breakdown} totals={t} /> : null}
          <Months months={d.months || []} />
          {!vendorId ? <TopVendors rows={d.topVendors || []} canSeeVendors={canSeeVendors} onFilter={(id) => setVendorId(String(id))} /> : null}
          <T weight="bold" size={14} color={colors.text}>{`Paid jobs · ${plural(d.total || 0, 'paid job')}`}</T>
          <PagedList
            list={list}
            empty={<EmptyState icon="wallet-outline" title="No paid jobs in this period" message="Earnings appear when vendors mark a job as paid." />}
            renderItem={(b) => {
              const net = netOf(b.netToPlatformPaise);
              return (
                <PCard testID={`partner-earnings-job-${b._id}`}>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
                        {b.offerTitle}
                      </T>
                      <T size={12} color={colors.muted} numberOfLines={2}>{`${b.customer?.name || 'Member'}${!vendorId && b.vendor ? ` · ${b.vendor.name || 'Unnamed'}` : ''}`}</T>
                    </View>
                    <T size={12} color={colors.muted}>
                      {formatDate(b.paidAt)}
                    </T>
                  </View>
                  <KeyValue label="Vendor price" value={moneyOr(b.vendorPricePaise, 'On request')} />
                  <KeyValue label="Member price" value={moneyOr(b.memberPricePaise, 'On request')} />
                  <KeyValue label="Cash" value={money(b.cashPaise)} strong />
                  <KeyValue label={`Commission (${formatPercent(b.commissionPercent)})`} value={money(b.commissionPaise)} />
                  {b.discountPaise ? <KeyValue label="Member discount" value={`−${money(b.discountPaise)}`} valueColor={colors.danger} /> : null}
                  {b.walletPaise ? <KeyValue label="Member wallet" value={`−${money(b.walletPaise)}`} valueColor={colors.danger} /> : null}
                  <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
                  <KeyValue label="Vendor earned" value={money(b.vendorEarningsPaise)} />
                  <T size={11} color={colors.subtle}>{`Paid ${formatDateTime(b.paidAt)}`}</T>
                </PCard>
              );
            }}
          />
          <Hint>
            Each vendor has their own rates (set on the vendor’s page). Member price = vendor price + commission (commission % of the vendor price). A member who applies the discount pays member price − member discount (discount % of the commission). For each paid job: NIVASA net = commission − member discount; vendor earned = cash − NIVASA net. For “price on request” jobs the commission is taken out of the cash recorded. Vendors collect the cash, so NIVASA’s net is settled with them separately (see Service bookings). Product orders use the same rates per unit (the delivery charge goes to the vendor, without commission); cash-on-delivery orders count when delivered, online orders when paid — Cashfree splits the vendor’s share at payment. The “Paid jobs” list shows service bookings only (see Product orders).
          </Hint>
        </View>
      ) : null}
    </PartnerScreen>
  );
}

function Totals({ t, breakdown }) {
  const net = netOf(t.platformNetPaise);
  return (
    <PCard testID="partner-earnings-totals">
      <KeyValue label="NIVASA net earnings" value={net.text} valueColor={net.color} strong />
      <T size={11.5} color={colors.muted}>
        Commission − member discounts − member wallets
      </T>
      <Divider />
      <KeyValue label="NIVASA commission" value={money(t.commissionPaise)} />
      <KeyValue label="Member discounts" value={money(t.memberDiscountsPaise)} />
      <KeyValue label="Member wallets used" value={money(t.memberWalletPaise || 0)} />
      <T size={11.5} color={colors.muted}>
        {t.platformOwesVendorsPaise ? `NIVASA owes vendors ${money(t.platformOwesVendorsPaise)} for these` : 'Joining bonus spent by members, paid by NIVASA'}
      </T>
      <KeyValue label="Vendor earnings" value={money(t.vendorEarningsPaise)} />
      <KeyValue label="Member prices" value={money(t.grossPaise)} />
      <T size={11.5} color={colors.muted}>{`${money(t.cashCollectedPaise)} cash + ${money(t.memberDiscountsPaise)} discounts + ${money(t.memberWalletPaise || 0)} wallets`}</T>
      <KeyValue label="Paid jobs & orders" value={(t.paidJobs || 0).toLocaleString('en-IN')} />
      <T size={11.5} color={colors.muted}>
        {breakdown ? `${(breakdown.services?.paidJobs || 0).toLocaleString('en-IN')} service jobs · ${(breakdown.products?.paidJobs || 0).toLocaleString('en-IN')} product orders` : 'Jobs vendors marked as paid'}
      </T>
    </PCard>
  );
}

/** Services vs products vs total (GET /platform/earnings → breakdown). */
function Breakdown({ breakdown, totals }) {
  const rows = [
    ['Services', breakdown.services || {}],
    ['Products', breakdown.products || {}],
    ['Total', totals],
  ];
  return (
    <PCard testID="partner-earnings-breakdown">
      <T weight="bold" size={14} color={colors.navy}>
        Services vs products
      </T>
      {rows.map(([label, r], i) => {
        const net = netOf(r.platformNetPaise || 0);
        return (
          <View key={label} style={{ gap: 4 }}>
            {i ? <Divider /> : null}
            <T weight="extrabold" size={13} color={colors.text}>{`${label} · ${(r.paidJobs || 0).toLocaleString('en-IN')} paid`}</T>
            <KeyValue label="Member prices" value={money(r.grossPaise || 0)} />
            <KeyValue label="Commission" value={money(r.commissionPaise || 0)} />
            <KeyValue label="Member discounts" value={money(r.memberDiscountsPaise || 0)} />
            <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
            <KeyValue label="Vendor earnings" value={money(r.vendorEarningsPaise || 0)} />
          </View>
        );
      })}
    </PCard>
  );
}

function Months({ months }) {
  return (
    <PCard testID="partner-earnings-months">
      <T weight="bold" size={14} color={colors.navy}>
        By month
      </T>
      {months.length ? (
        months.map((m, i) => {
          const net = netOf(m.platformNetPaise);
          return (
            <View key={m.month} style={{ gap: 4 }}>
              {i ? <Divider /> : null}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <T weight="extrabold" size={13} color={colors.text}>
                  {monthLabel(m.month)}
                </T>
                <T size={12} color={colors.muted}>
                  {plural(m.paidJobs, 'paid job')}
                </T>
              </View>
              <KeyValue label="Cash collected" value={money(m.cashCollectedPaise)} />
              <KeyValue label="Commission" value={money(m.commissionPaise)} />
              <KeyValue label="Member discounts" value={m.memberDiscountsPaise ? `−${money(m.memberDiscountsPaise)}` : money(0)} valueColor={m.memberDiscountsPaise ? colors.danger : undefined} />
              <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
              <KeyValue label="Vendors earned" value={money(m.vendorEarningsPaise)} />
            </View>
          );
        })
      ) : (
        <EmptyState icon="bar-chart-outline" title="No paid jobs in this period" message="Earnings appear when vendors mark jobs as paid." />
      )}
    </PCard>
  );
}

function TopVendors({ rows, canSeeVendors, onFilter }) {
  return (
    <PCard testID="partner-earnings-top-vendors">
      <T weight="bold" size={14} color={colors.navy}>
        Top vendors
      </T>
      {rows.length ? (
        rows.map((r, i) => {
          const net = netOf(r.platformNetPaise);
          return (
            <View key={String(r.vendor?._id || i)} style={{ gap: 4 }}>
              {i ? <Divider /> : null}
              <T weight="extrabold" size={13} color={colors.text} numberOfLines={2}>
                {vendorLabel(r.vendor)}
              </T>
              {r.vendor?.businessName && r.vendor?.name ? (
                <T size={11.5} color={colors.muted} numberOfLines={1}>
                  {r.vendor.name}
                </T>
              ) : null}
              <KeyValue label="Paid jobs" value={(r.paidJobs || 0).toLocaleString('en-IN')} />
              <KeyValue label="Cash collected" value={money(r.cashCollectedPaise)} />
              <KeyValue label="Commission" value={money(r.commissionPaise)} />
              <KeyValue label="Member discounts" value={r.memberDiscountsPaise ? `−${money(r.memberDiscountsPaise)}` : money(0)} valueColor={r.memberDiscountsPaise ? colors.danger : undefined} />
              <KeyValue label="NIVASA net" value={net.text} valueColor={net.color} />
              <KeyValue label="Vendor earned" value={money(r.vendorEarningsPaise)} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                <TextLink title="Only this" size={12} onPress={() => onFilter(r.vendor._id)} />
                {canSeeVendors && r.vendor?._id ? <TextLink title="Open vendor" size={12} onPress={() => router.push(`/partner/vendors/${r.vendor._id}`)} /> : null}
              </View>
            </View>
          );
        })
      ) : (
        <EmptyState icon="id-card-outline" title="No vendor earnings in this period" />
      )}
    </PCard>
  );
}

function CustomRange({ value, onApply }) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState(null);
  const set = (k) => (v) => (setDraft((x) => ({ ...x, [k]: v.trim() })), setError(null));
  const apply = () => {
    const err = rangeError(draft.from, draft.to);
    setError(err);
    if (!err) onApply(draft);
  };
  return (
    <PCard testID="partner-earnings-custom">
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Field label="From" value={draft.from} onChangeText={set('from')} placeholder="YYYY-MM-DD" maxLength={10} keyboardType="numbers-and-punctuation" style={{ flex: 1 }} testID="partner-earnings-from" />
        <Field label="To" value={draft.to} onChangeText={set('to')} placeholder="YYYY-MM-DD" maxLength={10} keyboardType="numbers-and-punctuation" style={{ flex: 1 }} testID="partner-earnings-to" />
      </View>
      {error ? (
        <T size={12} color={colors.danger} accessibilityRole="alert" testID="partner-earnings-range-error">
          {error}
        </T>
      ) : null}
      <Button title="Apply" icon="funnel-outline" variant="brand" small onPress={apply} testID="partner-earnings-apply" />
    </PCard>
  );
}
