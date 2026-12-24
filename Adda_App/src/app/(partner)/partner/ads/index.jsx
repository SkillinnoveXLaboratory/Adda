import { useCallback, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { Badge, Button, Chips, EmptyState, T } from '../../../../components/ui';
import { ActionRow, PagedList, PartnerScreen, PCard, usePagedList, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { absoluteUrl } from '../../../../lib/api';
import { formatDate, timeAgo, titleCase } from '../../../../lib/format';
import { AD_KIND, AD_STATUS_TONE, adWhere, plural, takeStale, useAdDecision } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const TABS = [
  { value: 'pending', label: 'Pending' },
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'All' },
];
const KINDS = [
  { value: '', label: 'Properties & services' },
  { value: 'property', label: 'Properties' },
  { value: 'service', label: 'Services' },
];
const EMPTY = {
  pending: ['No ads waiting for review', 'When a verified vendor asks to boost a listing it appears here.'],
  active: ['No ads running', undefined],
  expired: ['No expired ads', undefined],
  rejected: ['No rejected ads', undefined],
  cancelled: ['No cancelled ads', 'Ads the vendor withdrew or stopped early show here.'],
  all: ['No ads yet', undefined],
};

/**
 * Ads (boosts) (Master Admin → Ads, permission ads.view; approve / reject need ads.manage). Verified vendors ask to show
 * a listing first in its category and city, marked Sponsored. GET /platform/ads, POST /platform/ads/:id/review.
 */
export default function PartnerAds() {
  const { canManage } = useAuth();
  const manage = canManage('ads');
  const [status, setStatus] = useState('pending');
  const [kind, setKind] = useState('');
  const list = usePagedList('/platform/ads', { status, kind, sort: status === 'pending' ? 'createdAt' : '-createdAt' });
  const { reload } = list;
  useFocusEffect(
    useCallback(() => {
      if (takeStale('ads')) reload();
    }, [reload]),
  );
  const decide = useAdDecision(list.reload);
  const [emptyTitle, emptyMessage] = EMPTY[status];

  return (
    <PartnerScreen area="ads" title="Ads (boosts)" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        Verified vendors ask to show a listing first in its category and city, marked Sponsored. Review each request — no payment is taken.
      </T>
      <Chips options={TABS} value={status} onChange={setStatus} />
      <Chips options={KINDS} value={kind} onChange={setKind} />
      {status === 'pending' ? <ViewOnlyNote area="ads" what="approve or reject ads" /> : null}
      <PagedList
        list={list}
        empty={<EmptyState icon="rocket-outline" title={emptyTitle} message={emptyMessage} />}
        renderItem={(a) => (
          <PCard onPress={() => router.push(`/partner/ads/${a._id}`)} testID={`partner-ad-${a._id}`}>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              {a.listing?.photo?.url ? <Image source={{ uri: absoluteUrl(a.listing.photo.url) }} style={styles.thumb} accessibilityIgnoresInvertColors /> : <View style={[styles.thumb, styles.thumbEmpty]}><Ionicons name={a.kind === 'service' ? 'construct-outline' : 'home-outline'} size={18} color={colors.subtle} /></View>}
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
                  {a.listing?.title || a.listingTitle}
                </T>
                <T size={12} color={colors.muted} numberOfLines={1}>
                  {a.listing ? (a.listing.moderationStatus === 'approved' ? a.listing.city : `Listing ${titleCase(a.listing.moderationStatus || '').toLowerCase()}`) : 'Listing deleted'}
                </T>
                <T size={12} color={colors.muted} numberOfLines={1}>{`${AD_KIND[a.kind] || titleCase(a.kind || '')} · ${a.vendor?.name || 'Unnamed'}`}</T>
                <T size={12} color={colors.muted} numberOfLines={2}>{`${adWhere(a)} · ${plural(a.days, 'day')}`}</T>
                <T size={11.5} color={colors.subtle}>{a.startsAt ? `${formatDate(a.startsAt)} → ${formatDate(a.endsAt)}` : `Submitted ${timeAgo(a.createdAt)}`}</T>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Badge tone={AD_STATUS_TONE[a.status]} label={titleCase(a.status || '')} />
                <Ionicons name="chevron-forward" size={16} color={colors.subtle} />
              </View>
            </View>
            {manage && a.status === 'pending' ? (
              <ActionRow>
                <Button key="rj" small variant="danger" title="Reject" icon="close" loading={decide.busyId === `${a._id}:rejected`} onPress={() => decide.start(a, 'rejected')} accessibilityLabel={`Reject ad for ${a.listingTitle}`} style={{ flex: 1 }} testID="partner-ad-row-reject" />
                <Button key="ap" small variant="brand" title="Approve" icon="checkmark" loading={decide.busyId === `${a._id}:approved`} onPress={() => decide.start(a, 'approved')} accessibilityLabel={`Approve ad for ${a.listingTitle}`} style={{ flex: 1 }} testID="partner-ad-row-approve" />
              </ActionRow>
            ) : null}
          </PCard>
        )}
      />
      {decide.sheet}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  thumb: { width: 48, height: 48, borderRadius: 12, backgroundColor: colors.divider },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
});
