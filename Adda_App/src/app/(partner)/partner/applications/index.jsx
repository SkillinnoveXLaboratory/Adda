import { useState } from 'react';
import { router } from 'expo-router';
import { Badge } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { timeAgo } from '../../../../lib/format';

const TABS = [
  { value: '', label: 'Needs review' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'under_review', label: 'Under review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'draft', label: 'Drafts' },
];

/** Society applications (Master Admin → Applications, permission applications.view). */
export default function PartnerApplications() {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const list = usePagedList('/platform/society-registrations', { status, q, sort: '-createdAt' });
  return (
    <PartnerScreen area="applications" title="Society applications" refreshing={list.refreshing} onRefresh={list.refresh}>
      <ListFilters search={q} onSearch={setQ} placeholder="Society, city or reference" filters={TABS} value={status} onChange={setStatus} />
      <PagedList
        list={list}
        renderItem={(r) => (
          <PCard onPress={() => router.push(`/partner/applications/${r._id}`)} testID={`partner-app-${r.referenceCode}`}>
            <CardHead title={r.societyName} right={<Badge status={r.status} />} chevron lines={[`${r.referenceCode} · ${[r.city, r.state].filter(Boolean).join(', ')}`, `${r.representative?.name || ''} · ${timeAgo(r.submittedAt || r.createdAt)}${r.documents?.length ? ` · ${r.documents.length} doc${r.documents.length === 1 ? '' : 's'}` : ''}`]} />
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
