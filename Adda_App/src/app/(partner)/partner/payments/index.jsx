import { useState } from 'react';
import { View } from 'react-native';
import { Badge, Chips, EmptyState, Hint, KeyValue, T } from '../../../../components/ui';
import { CardHead, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { formatDate, money, titleCase } from '../../../../lib/format';
import { paymentMethodLabel, providerName } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const STATUSES = [{ value: '', label: 'All statuses' }, ...['created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded', 'reversed'].map((s) => ({ value: s, label: titleCase(s) }))];

/**
 * Payments monitor (Master Admin → Payments, permission payments.view — view only). Every maintenance payment across
 * societies. GET /platform/payments (status, societyId); the society filter needs societies.view (GET /platform/societies).
 */
export default function PartnerPayments() {
  const { canView } = useAuth();
  const canSeeSocieties = canView('societies');
  const [status, setStatus] = useState('');
  const [societyId, setSocietyId] = useState('');
  const config = useApi('/public/config', { refetchOnFocus: false });
  const gw = config.data?.payments || null;
  const societies = useApi(canSeeSocieties ? '/platform/societies' : null, { query: { limit: 100, sort: 'name' }, enabled: canSeeSocieties, refetchOnFocus: false });
  const list = usePagedList('/platform/payments', { status, societyId, sort: '-createdAt' });
  const societyOptions = [{ value: '', label: 'All societies' }, ...(societies.data?.items || []).map((s) => ({ value: s._id, label: s.name }))];

  return (
    <PartnerScreen area="payments" title="Payments monitor" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted}>
        Every maintenance payment across societies
      </T>
      {gw ? (
        <Hint tone={gw.gatewayConfigured ? 'green' : 'amber'} icon="card-outline">
          {gw.gatewayConfigured
            ? `Payment gateway configured (${providerName(gw.provider) || 'Payment gateway'}${gw.mode === 'sandbox' ? ' · Test mode' : ''}). Online collection through ${providerName(gw.provider) || 'the gateway'} works for societies whose settlement you have verified.${gw.mode === 'sandbox' ? ' Test mode (Cashfree sandbox): no real money moves.' : ''}`
            : 'Payment gateway not configured. No gateway keys are set on the server, so online payments are unavailable everywhere. Societies record payments offline.'}
        </Hint>
      ) : null}
      {canSeeSocieties && societies.data?.items?.length ? <Chips options={societyOptions} value={societyId} onChange={setSocietyId} /> : null}
      <Chips options={STATUSES} value={status} onChange={setStatus} />
      <PagedList
        list={list}
        empty={<EmptyState icon="cash-outline" title="No payments found" />}
        renderItem={(p) => (
          <PCard testID={`partner-payment-${p._id}`}>
            <CardHead title={p.society?.name || '—'} right={<Badge status={p.status} />} lines={[`${formatDate(p.paidOn || p.createdAt)}${p.invoice?.invoiceNumber ? ` · Invoice ${p.invoice.invoiceNumber}` : ''}`]} />
            <View style={{ flexDirection: 'row' }}>
              <Badge tone={p.channel === 'online' ? 'info' : 'neutral'} label={titleCase(p.channel || '')} />
            </View>
            <KeyValue label="Amount" value={money(p.amountPaise)} strong />
            <KeyValue label="Method" value={paymentMethodLabel(p)} />
            <KeyValue label="Gateway / ref" value={p.providerPaymentId || p.providerOrderId || p.referenceNumber || '—'} />
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
