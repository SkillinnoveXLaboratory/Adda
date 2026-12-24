import { Image, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, ErrorState, Hint, LoadingList, T } from '../../../../components/ui';
import { ActionRow, KVBlock, PartnerScreen, PCard, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl } from '../../../../lib/api';
import { formatDate, formatDateTime, titleCase } from '../../../../lib/format';
import { AD_KIND, AD_STATUS_TONE, adWhere, KYC_LABEL, markStale, plural, priceText, useAdDecision } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const KYC_TONE = { approved: 'success', pending: 'warning', rejected: 'danger', not_submitted: 'neutral' };

/**
 * One boost request (Master Admin → Ads → ad drawer, permission ads.view): the boost, the vendor (KYC) and the listing as
 * the vendor posted it. Approve / Reject need ads.manage. GET /platform/ads/:id, POST /platform/ads/:id/review.
 */
export default function PartnerAd() {
  const { id } = useLocalSearchParams();
  const { canManage, canView } = useAuth();
  const q = useApi(`/platform/ads/${id}`);
  const decide = useAdDecision((r) => {
    if (!r?._id) return;
    markStale('ads');
    q.reload();
  });
  const a = q.data;
  const kind = a?.kind;
  const l = a?.listingDetail;
  const pending = a?.status === 'pending';

  return (
    <PartnerScreen area="ads" title={a?.listingTitle || 'Ad'} fallback="/partner/ads" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !a ? <LoadingList rows={3} card={120} /> : null}
      {q.error && !a ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {a ? (
        <View style={{ gap: 12 }} testID="partner-ad-detail">
          <KVBlock
            title="Boost requested"
            rows={[
              ['Location', adWhere(a)],
              ['Duration', plural(a.days, 'day')],
              ['Runs', a.startsAt ? `${formatDate(a.startsAt)} → ${formatDate(a.endsAt)}` : null],
              ['Requested', formatDateTime(a.createdAt)],
              ['Reviewed', a.reviewedAt ? formatDateTime(a.reviewedAt) : null],
              ['Review note', a.reviewNote],
            ]}
          >
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Badge tone={AD_STATUS_TONE[a.status]} label={titleCase(a.status || '')} />
              <Badge tone="info" label={AD_KIND[kind] || titleCase(kind || '')} />
            </View>
            {pending ? (
              <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
                {`If approved, the listing is shown first in its category in ${a.city}, marked Sponsored, for ${plural(a.days, 'day')} starting now. No payment is taken for ads.`}
              </T>
            ) : null}
          </KVBlock>

          <PCard testID="partner-ad-vendor">
            <T weight="bold" size={14} color={colors.navy}>
              Vendor
            </T>
            <T weight="bold" size={13.5} numberOfLines={2}>
              {a.vendor?.businessName || a.vendor?.name || 'Unknown vendor'}
            </T>
            <T size={12} color={colors.muted} numberOfLines={2}>
              {[a.vendor?.businessName && a.vendor?.name, a.vendor?.phone, a.vendor?.city].filter(Boolean).join(' · ')}
            </T>
            <View style={{ flexDirection: 'row' }}>
              <Badge tone={KYC_TONE[a.vendor?.kycStatus] || 'neutral'} label={KYC_LABEL[a.vendor?.kycStatus] || titleCase(a.vendor?.kycStatus || '')} />
            </View>
            {a.vendor?._id && canView('vendors') ? <Button title="View vendor" variant="outline" small onPress={() => router.push(`/partner/vendors/${a.vendor._id}`)} testID="partner-ad-open-vendor" /> : null}
          </PCard>
          {pending && a.vendor?.kycStatus !== 'approved' ? <Hint tone="amber" icon="alert-circle-outline">This vendor’s KYC is no longer approved. Consider rejecting the ad.</Hint> : null}

          <T weight="bold" size={14} color={colors.text}>
            Listing
          </T>
          {l ? (
            <>
              {l.photos?.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {l.photos.map((p) => (
                    <Pressable key={p._id || p.url} onPress={() => Linking.openURL(absoluteUrl(p.url)).catch(() => {})} accessibilityRole="imagebutton" accessibilityLabel="Open photo">
                      <Image source={{ uri: absoluteUrl(p.url) }} style={styles.photo} accessibilityIgnoresInvertColors />
                    </Pressable>
                  ))}
                </ScrollView>
              ) : (
                <Hint icon="image-outline">No photos on this listing</Hint>
              )}
              <PCard>
                <T weight="extrabold" size={18} color={colors.navy}>
                  {`${priceText(l, kind)}${kind === 'property' && l.listingType === 'rent' ? ' /month' : ''}`}
                </T>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <Badge status={l.moderationStatus} label={`Listing ${titleCase(l.moderationStatus || '').toLowerCase()}`} />
                  {kind === 'property' && l.availability && l.availability !== 'available' ? <Badge tone="danger" label={titleCase(l.availability)} /> : null}
                  {kind === 'service' && l.status && l.status !== 'active' ? <Badge tone="danger" label={titleCase(l.status)} /> : null}
                </View>
                {l.description ? (
                  <T size={13} color={colors.textSoft} style={{ lineHeight: 19 }}>
                    {l.description}
                  </T>
                ) : null}
              </PCard>
              <KVBlock
                rows={
                  kind === 'property'
                    ? [
                        ['Type', `${titleCase(l.listingType || '')} · ${titleCase(l.propertyType || '')}`],
                        ['Location', [l.locality, l.city].filter(Boolean).join(', ')],
                        ['Bedrooms / bathrooms', l.bedrooms || l.bathrooms ? `${l.bedrooms ?? '—'} / ${l.bathrooms ?? '—'}` : null],
                        ['Area', l.areaSqft ? `${l.areaSqft.toLocaleString('en-IN')} sq ft` : null],
                        ['Furnishing', l.furnishing && titleCase(l.furnishing)],
                        ['Amenities', l.amenities?.length ? l.amenities.join(', ') : null],
                        ['Posted', formatDate(l.createdAt)],
                      ]
                    : [
                        ['Category', l.category?.name],
                        ['Pricing', titleCase(l.priceType || '')],
                        ['Service area', [l.serviceArea, l.city].filter(Boolean).join(', ')],
                        ['Experience', l.experienceYears ? `${l.experienceYears} years` : null],
                        ['Availability', l.availabilityNote],
                        ['Posted', formatDate(l.createdAt)],
                      ]
                }
              />
            </>
          ) : (
            <Hint tone="amber" icon="alert-circle-outline">
              The listing was deleted. This ad can’t run.
            </Hint>
          )}

          {pending && canManage('ads') ? (
            <ActionRow>
              <Button key="rj" variant="danger" title="Reject" icon="close" loading={decide.busyId === `${a._id}:rejected`} onPress={() => decide.start(a, 'rejected')} style={{ flex: 1 }} testID="partner-ad-reject" />
              <Button key="ap" variant="brand" title="Approve ad" icon="checkmark" loading={decide.busyId === `${a._id}:approved`} onPress={() => decide.start(a, 'approved')} style={{ flex: 1.3 }} testID="partner-ad-approve" />
            </ActionRow>
          ) : null}
          {pending ? <ViewOnlyNote area="ads" what="approve or reject ads" /> : null}
        </View>
      ) : null}
      {decide.sheet}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  photo: { width: 140, height: 140, borderRadius: 12, backgroundColor: colors.divider },
});
