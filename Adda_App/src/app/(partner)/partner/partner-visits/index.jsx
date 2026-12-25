import { useState } from 'react';
import { Linking, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Chips, EmptyState, TextLink } from '../../../../components/ui';
import { ActionRow, ListFilters, PagedList, PartnerScreen, usePagedList, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { VisitCard } from '../../../../components/VisitCard';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { mapUrl } from '../../../../lib/visits';

const TABS = [
  { value: '', label: 'All' },
  { value: 'assigned', label: 'To visit' },
  { value: 'visited', label: 'Visited' },
  { value: 'cancelled', label: 'Cancelled' },
];

/**
 * Partner → Partner visits (Master Admin → Partner visits, area `visits`): every partner's visits, filtered by status
 * and partner. With visits.manage: "Assign visit" and cancel a visit still to do. Editing a visit: Master Admin.
 */
export default function PartnerVisitsOversight() {
  const { canManage } = useAuth();
  const manage = canManage('visits');
  const [status, setStatus] = useState('');
  const [partner, setPartner] = useState('');
  const [q, setQ] = useState('');
  const partners = useApi('/platform/visits/partners');
  const list = usePagedList('/platform/visits', { status, partner, q });
  const [ask, sheet] = useTextPrompt();
  const [cancel, cancelling] = usePartnerAction((v, reason) => api(`/platform/visits/${v._id}/cancel`, { method: 'POST', body: reason ? { reason } : {} }), { success: 'Visit cancelled', onDone: () => list.reload() });
  const askCancel = async (v) => {
    const reason = await ask({ title: `Cancel the visit to ${v.societyName}?`, message: `${v.partner?.name || 'The partner'} will no longer see it under To visit. It stays here as cancelled.`, label: 'Reason (optional)', placeholder: 'e.g. The society already joined', min: 0, max: 300, confirmText: 'Cancel visit', destructive: true });
    if (reason !== null) cancel(v, reason);
  };
  const partnerChips = [{ value: '', label: 'All partners' }, ...(partners.data?.items || []).map((p) => ({ value: p._id, label: p.active ? p.name : `${p.name} (off)` }))];

  return (
    <PartnerScreen
      area="visits"
      title="Partner visits"
      refreshing={list.refreshing}
      onRefresh={list.refresh}
      footer={manage ? <Button title="Assign visit" icon="add-circle-outline" onPress={() => router.push('/partner/partner-visits/new')} testID="visit-assign" /> : null}
    >
      <View style={{ gap: 12 }} testID="partner-visits-oversight">
        <ViewOnlyNote area="visits" what="assign or cancel visits" />
        <ListFilters search={q} onSearch={setQ} placeholder="Society name" filters={TABS} value={status} onChange={setStatus} />
        {partnerChips.length > 2 ? <Chips options={partnerChips} value={partner} onChange={setPartner} /> : null}
        <PagedList
          list={list}
          empty={<EmptyState icon="map-outline" title="No visits here" message="Partners save visits from My visits in the app. Visits assigned to them show up here too." />}
          renderItem={(v) => (
            <View style={{ gap: 6 }}>
              <VisitCard v={v} showPartner />
              <ActionRow>
                {v.visitLocation ? <TextLink title="Where they were" onPress={() => Linking.openURL(mapUrl(v.visitLocation)).catch(() => {})} /> : null}
                {manage && v.status === 'assigned' ? <Button title="Cancel visit" icon="close-circle-outline" variant="danger" small loading={cancelling} onPress={() => askCancel(v)} /> : null}
              </ActionRow>
            </View>
          )}
        />
      </View>
      {sheet}
    </PartnerScreen>
  );
}
