import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, EmptyState, Hint, T } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { formatDateTime } from '../../../../lib/format';
import { colors } from '../../../../theme';

const TABS = [
  { value: '', label: 'All' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'under_review', label: 'Under review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

const PROPERTY = { building: 'Building', plot: 'Plot' };

/**
 * Partner → Add society (area onboarding): the societies this partner added ("Added by me", GET
 * /platform/my-society-registrations) and, with onboarding.manage, the "Add society" form. Every society added here
 * waits for approval by the platform owner or another partner.
 */
export default function PartnerAddSocietyList() {
  const { canManage, canView } = useAuth();
  const manage = canManage('onboarding');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const list = usePagedList('/platform/my-society-registrations', { status, q, sort: '-createdAt' });
  const add = () => router.push('/partner/add-society/new');

  return (
    <PartnerScreen area="onboarding" title="Add society" refreshing={list.refreshing} onRefresh={list.refresh}>
      <View style={{ gap: 12 }} testID="partner-add-society-list">
        {manage ? (
          <Button title="Add society" icon="add-circle-outline" variant="brand" onPress={add} testID="partner-add-society-open" />
        ) : (
          <ViewOnlyNote area="onboarding" what="add societies" />
        )}
        <Hint icon="shield-checkmark-outline">Every society you add is sent for approval. The platform owner or another partner approves it — you can’t approve your own.</Hint>
        <T weight="bold" size={14} color={colors.navy}>
          Added by me
        </T>
        <ListFilters search={q} onSearch={setQ} placeholder="Society or reference" filters={TABS} value={status} onChange={setStatus} />
        <PagedList
          list={list}
          empty={<EmptyState icon="business-outline" title={status || q ? 'No matches' : 'No societies added yet'} message={status || q ? 'No society you added matches this filter.' : manage ? 'Societies you add appear here with their approval status.' : 'Societies you add appear here.'} action={manage && !status && !q ? 'Add society' : undefined} onAction={manage && !status && !q ? add : undefined} />}
          renderItem={(r) => {
            const openable = r.status === 'approved' && r.society && canView('societies');
            const units = r.totalUnits ? `${r.totalUnits} ${r.propertyType === 'plot' ? (r.totalUnits === 1 ? 'plot' : 'plots') : r.totalUnits === 1 ? 'flat' : 'flats'}` : null;
            return (
              <PCard testID={`partner-add-society-item-${r.referenceCode}`}>
                <CardHead title={r.societyName} right={<Badge status={r.status} />} lines={[[r.referenceCode, r.city].filter(Boolean).join(' · '), [PROPERTY[r.propertyType], units].filter(Boolean).join(' · '), r.submittedAt ? `Submitted ${formatDateTime(r.submittedAt)}` : null, r.reviewedAt && r.status !== 'submitted' ? `Reviewed ${formatDateTime(r.reviewedAt)}` : null]} />
                {r.status === 'rejected' && r.decisionReason ? <Hint tone="coral" icon="close-circle-outline">{`Rejection reason: ${r.decisionReason}`}</Hint> : null}
                {openable ? <Button title="Open society" variant="outline" small icon="business-outline" onPress={() => router.push(`/partner/societies/${r.society}`)} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID={`partner-add-society-open-${r.referenceCode}`} /> : null}
              </PCard>
            );
          }}
        />
      </View>
    </PartnerScreen>
  );
}
