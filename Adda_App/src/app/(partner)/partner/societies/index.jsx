import { useState } from 'react';
import { router } from 'expo-router';
import { Badge, Button, EmptyState } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { formatDate } from '../../../../lib/format';

const TABS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
];

const plural = (n, one, many) => `${n || 0} ${n === 1 ? one : many}`;

/** Every society on Nivasa (Master Admin → Societies, permission societies.view). Tap a society for its detail. */
export default function PartnerSocieties() {
  const { canView } = useAuth();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const list = usePagedList('/platform/societies', { status, q, sort: '-createdAt' });
  const filtered = Boolean(q || status);
  return (
    <PartnerScreen area="societies" title="Societies" refreshing={list.refreshing} onRefresh={list.refresh}>
      {canView('applications') ? <Button title="Society applications" icon="document-text-outline" variant="alt" small style={{ minHeight: 44 }} onPress={() => router.push('/partner/applications')} testID="partner-societies-applications" /> : null}
      <ListFilters search={q} onSearch={setQ} placeholder="Name, city or code" filters={TABS} value={status} onChange={setStatus} />
      <PagedList
        list={list}
        empty={<EmptyState icon="business-outline" title={filtered ? 'No societies match' : 'No societies yet'} message={filtered ? 'Try another search or filter.' : 'Approve a society application to create the first one.'} />}
        renderItem={(s) => (
          <PCard onPress={() => router.push(`/partner/societies/${s._id}`)} testID={`partner-society-${s.code}`}>
            <CardHead
              title={s.name}
              right={<Badge status={s.status} />}
              chevron
              lines={[`${s.code}${[s.area, s.city, s.state].filter(Boolean).length ? ` · ${[s.area, s.city, s.state].filter(Boolean).join(', ')}` : ''}`, `${plural(s.residentCount, 'resident', 'residents')} · ${plural(s.staffCount, 'staff', 'staff')} · Online pay ${s.payments?.onlineEnabled ? 'enabled' : 'off'}`, `Joined ${formatDate(s.createdAt)}`]}
            />
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
