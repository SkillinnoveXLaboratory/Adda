import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Button, Chips, EmptyState, T } from '../../../../components/ui';
import { PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { VisitCard } from '../../../../components/VisitCard';
import { colors } from '../../../../theme';

const TABS = [
  { value: 'assigned', label: 'To visit' },
  { value: 'visited', label: 'Visited' },
  { value: 'cancelled', label: 'Cancelled' },
];

/**
 * Partner → My visits (every partner, skills/partner-visits): visits the admin assigned ("To visit") and the ones
 * done. "Log a visit" records a visit to a society that wasn't planned — with the phone's current location.
 */
export default function PartnerVisits() {
  const [status, setStatus] = useState('assigned');
  const list = usePagedList('/platform/my-visits', { status });
  const counts = list.data?.counts || {};
  return (
    <PartnerScreen tab title="My visits" refreshing={list.refreshing} onRefresh={list.refresh}>
      <View style={{ gap: 12 }} testID="partner-visits">
        <PCard>
          <T weight="bold" size={14} color={colors.navy}>
            Visiting a society?
          </T>
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            Save the visit while you are there: your current location, what happened and a short note. The platform owner sees it in Master Admin.
          </T>
          <Button title="Log a visit" icon="add-circle-outline" onPress={() => router.push('/partner/visit/new')} testID="visit-log" />
        </PCard>
        <Chips options={TABS.map((t) => ({ ...t, label: counts[t.value] ? `${t.label} (${counts[t.value]})` : t.label }))} value={status} onChange={setStatus} />
        <PagedList
          list={list}
          empty={
            <EmptyState
              icon={status === 'assigned' ? 'map-outline' : 'walk-outline'}
              title={status === 'assigned' ? 'Nothing to visit' : status === 'visited' ? 'No visits yet' : 'No cancelled visits'}
              message={status === 'assigned' ? 'Visits the admin plans for you show up here. You can still log any visit you make.' : status === 'visited' ? 'Visits you save show up here.' : undefined}
            />
          }
          renderItem={(v) => <VisitCard v={v} onPress={() => router.push(`/partner/visit/${v._id}`)} />}
        />
      </View>
    </PartnerScreen>
  );
}
