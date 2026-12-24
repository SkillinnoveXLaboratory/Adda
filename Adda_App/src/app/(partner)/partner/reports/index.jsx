import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Badge, EmptyState, Hint, T, TextLink } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { formatDateTime, timeAgo, titleCase } from '../../../../lib/format';
import { colors } from '../../../../theme';

const TABS = ['open', 'actioned', 'dismissed'].map((s) => ({ value: s, label: titleCase(s) }));

/**
 * Content reports (Master Admin → Reports, permission reports.view — view only, Master Admin has no actions here either).
 * Reports raised by users across Nivasa. GET /platform/content-reports?status=open|actioned|dismissed.
 */
export default function PartnerReports() {
  const { canView } = useAuth();
  const [status, setStatus] = useState('open');
  const list = usePagedList('/platform/content-reports', { status, sort: '-createdAt' });

  return (
    <PartnerScreen area="reports" title="Content reports" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted}>
        Reports raised by users across Nivasa
      </T>
      <Hint>Community posts and comments are moderated by each society’s staff. Reported property and marketplace listings can be actioned in Listings moderation (use “Reported only”).</Hint>
      {canView('listings') ? (
        <View style={{ flexDirection: 'row' }}>
          <TextLink title="Open Listings moderation" size={12.5} onPress={() => router.push('/partner/listings')} />
        </View>
      ) : null}
      <ListFilters filters={TABS} value={status} onChange={setStatus} />
      <PagedList
        list={list}
        empty={<EmptyState icon="flag-outline" title={`No ${status} reports`} />}
        renderItem={(r) => (
          <PCard testID={`partner-report-${r._id}`}>
            <CardHead title={titleCase(r.targetType || 'Content')} right={<Badge status={r.status} />} lines={[`${r.society?.name || 'Independent'} · reported by ${r.reporter?.name || '—'}`, `${timeAgo(r.createdAt)} · ${formatDateTime(r.createdAt)}`]} />
            <T size={13} color={colors.textSoft} style={{ lineHeight: 19 }} selectable>
              {r.reason || '—'}
            </T>
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
