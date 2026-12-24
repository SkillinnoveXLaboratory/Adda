import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Chips, EmptyState, T } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { formatDate, timeAgo, titleCase } from '../../../../lib/format';
import { colors } from '../../../../theme';

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Removed' },
];
const TYPES = [
  { value: '', label: 'All types' },
  { value: 'owner', label: 'Owners' },
  { value: 'tenant', label: 'Tenants' },
  { value: 'family', label: 'Family' },
];

/**
 * Members directory across every society (Master Admin → Members, permission members.view; GET /platform/members).
 * Contact details arrive masked; open a member for the full profile and actions.
 */
export default function PartnerMembers() {
  const { canView } = useAuth();
  const [status, setStatus] = useState('');
  const [societyId, setSocietyId] = useState('');
  const [residentType, setResidentType] = useState('');
  const [q, setQ] = useState('');
  // The society filter needs the societies list (societies.view); without it the filter is simply not offered.
  const societies = useApi(canView('societies') ? '/platform/societies' : null, { query: { limit: 100, sort: 'name' }, enabled: canView('societies'), refetchOnFocus: false });
  const list = usePagedList('/platform/members', { status, societyId, residentType, q, sort: '-createdAt' });
  const filtered = Boolean(q || status || societyId || residentType);
  const societyOptions = societies.data?.items?.length ? [{ value: '', label: 'All societies' }, ...societies.data.items.map((s) => ({ value: s._id, label: `${s.name} (${s.code})` }))] : null;
  return (
    <PartnerScreen area="members" title="Members directory" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12} color={colors.muted}>
        Every resident membership across all societies. Open a member for the full profile and actions.
      </T>
      <ListFilters search={q} onSearch={setQ} placeholder="Name, mobile, email or flat no" filters={STATUS_TABS} value={status} onChange={setStatus} />
      <View style={{ gap: 8 }} testID="partner-members-filters">
        {societyOptions ? <Chips options={societyOptions} value={societyId} onChange={setSocietyId} /> : null}
        <Chips options={TYPES} value={residentType} onChange={setResidentType} />
      </View>
      <PagedList
        list={list}
        empty={<EmptyState icon="people-outline" title={filtered ? 'No members match' : 'No members yet'} message="Residents appear here once they request to join a society." />}
        renderItem={(m) => (
          <PCard onPress={m.user?._id ? () => router.push(`/partner/members/${m.user._id}`) : undefined} testID={`partner-member-${m._id}`}>
            <CardHead
              title={m.user?.name || 'Unnamed'}
              right={<Badge status={m.status === 'cancelled' ? 'removed' : m.status} />}
              chevron={Boolean(m.user?._id)}
              lines={[
                m.user?.phone || m.user?.email || '—',
                `${m.society?.name || '—'}${[m.society?.code, m.society?.city].filter(Boolean).length ? ` · ${[m.society?.code, m.society?.city].filter(Boolean).join(' · ')}` : ''}`,
                `${[m.building?.name, m.flat?.number].filter(Boolean).join(' · ') || '—'} · ${titleCase(m.residentType || '')}`,
                `Requested ${formatDate(m.createdAt)} · last sign-in ${m.user?.lastLoginAt ? timeAgo(m.user.lastLoginAt) : 'never'}`,
              ]}
            />
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
