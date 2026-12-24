import { useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, EmptyState, T } from '../../../../components/ui';
import { ActionRow, KVBlock, PartnerScreen, PCard, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { absoluteUrl } from '../../../../lib/api';
import { formatDateTime, money, titleCase } from '../../../../lib/format';
import { DECISION, listingDecisions, listingOwner, markStale, priceText, recallItem, updateRemembered, useModerate } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

/**
 * One listing (Master Admin → Listings → listing drawer, permission listings.view): photos, price, details, owner and
 * reports. Approve / Reject / Remove need listings.manage (POST /platform/listings/:kind/:id/moderate). The API has no
 * GET-one route, so the listing comes from the list screen.
 */
export default function PartnerListing() {
  const { id } = useLocalSearchParams();
  const { canManage, canView } = useAuth();
  const [v, setV] = useState(() => recallItem('listings', id));
  const kind = v?._kind || 'property';
  const moderate = useModerate(kind, (r) => {
    if (!r?._id) return;
    markStale('listings');
    updateRemembered('listings', r);
    setV((x) => ({ ...x, moderationStatus: r.moderationStatus }));
  });

  if (!v) {
    return (
      <PartnerScreen area="listings" title="Listing" fallback="/partner/listings">
        <EmptyState icon="storefront-outline" title="Open this listing from the list" message="Listing details are shown from the Listings moderation list. Go back and tap the listing again." action="Listings" onAction={() => router.replace('/partner/listings')} />
      </PartnerScreen>
    );
  }
  const owner = listingOwner(v);
  const decisions = listingDecisions(v, canManage('listings'));
  const rows = [
    ['Location', [v.locality || v.serviceArea, v.city].filter(Boolean).join(', ')],
    kind === 'property' ? ['Type', `${titleCase(v.listingType || '')} · ${titleCase(v.propertyType || '')}`] : ['Category', v.category?.name],
    kind === 'property' ? ['Area', v.areaSqft ? `${v.areaSqft.toLocaleString('en-IN')} sq ft` : null] : kind === 'service' ? ['Pricing', titleCase(v.priceType || '')] : kind === 'product' ? ['Vendor price', money(v.pricePaise)] : ['Condition', titleCase(v.condition || '')],
    kind === 'property' ? ['Furnishing', v.furnishing && titleCase(v.furnishing)] : kind === 'product' ? ['Unit', v.unit] : ['Visibility', titleCase(v.visibility || '')],
    kind === 'product' && ['Stock', v.stock > 0 ? `${v.stock.toLocaleString('en-IN')} in stock` : 'Out of stock'],
    kind === 'product' && ['Max per order', v.maxPerOrder ? String(v.maxPerOrder) : null],
    kind === 'product' && ['Fulfilment', [v.delivery && `Delivery${v.deliveryChargePaise ? ` (${money(v.deliveryChargePaise)})` : ' (free)'}`, v.pickup && 'Pickup'].filter(Boolean).join(' · ')],
    kind === 'product' && ['Selling', v.status === 'paused' ? 'Paused by vendor' : 'Active'],
    kind === 'product' && ['Vendor mobile', owner?.phone],
    kind === 'service' && ['Experience', v.experienceYears ? `${v.experienceYears} years` : null],
    kind === 'service' && ['Availability', v.availabilityNote],
    kind !== 'product' && ['Contact', [v.contactName, v.contactPhone].filter(Boolean).join(' · ')],
    kind !== 'product' && ['Society', v.society?.name || 'Independent'],
    ['Posted by', owner?.name],
    ['Reports', String(v.reportCount || 0)],
    ['Moderator note', v.moderationNote],
  ]
    .filter(Boolean)
    .map(([k, val]) => [k, val || '—']);

  return (
    <PartnerScreen area="listings" title={v.title || 'Listing'} fallback="/partner/listings">
      <View style={{ gap: 12 }} testID="partner-listing-detail">
        {v.photos?.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {v.photos.map((p) => (
              <Pressable key={p._id || p.url} onPress={() => Linking.openURL(absoluteUrl(p.url)).catch(() => {})} accessibilityRole="imagebutton" accessibilityLabel="Open photo">
                <Image source={{ uri: absoluteUrl(p.url) }} style={styles.photo} accessibilityIgnoresInvertColors />
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        <PCard>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Badge status={v.moderationStatus} />
            {v.negotiable ? <Badge tone="info" label="Negotiable" /> : null}
            {v.reportCount > 0 ? <Badge tone="danger" label={`${v.reportCount} report${v.reportCount > 1 ? 's' : ''}`} /> : null}
          </View>
          <T weight="extrabold" size={18} color={colors.navy}>
            {`${priceText(v, kind)}${kind === 'property' && v.listingType === 'rent' ? ' /month' : ''}`}
          </T>
          {kind === 'product' ? (
            <T size={11.5} color={colors.muted}>
              {`Vendor price${v.unit ? ` per ${v.unit}` : ''} · members pay this; commission comes out of it`}
            </T>
          ) : null}
          <T size={12} color={colors.muted}>{`Posted ${formatDateTime(v.createdAt)}`}</T>
          {v.description ? (
            <T size={13} color={colors.textSoft} style={{ lineHeight: 19 }}>
              {v.description}
            </T>
          ) : null}
        </PCard>
        <KVBlock title="Details" rows={rows}>
          {kind !== 'marketplace' && owner?._id && canView('vendors') ? <Button title="Open vendor" variant="outline" small onPress={() => router.push(`/partner/vendors/${owner._id}`)} testID="partner-listing-vendor" /> : null}
        </KVBlock>
        <ActionRow>
          {decisions.map((d) => (
            <Button key={d} small variant={DECISION[d][1]} title={DECISION[d][0]} loading={moderate.busyId === `${v._id}:${d}`} onPress={() => moderate.start(v, d)} style={{ flexGrow: 1 }} testID={`partner-listing-detail-${d}`} />
          ))}
        </ActionRow>
        <ViewOnlyNote area="listings" what="approve, reject or remove listings" />
      </View>
      {moderate.sheet}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  photo: { width: 140, height: 140, borderRadius: 12, backgroundColor: colors.divider },
});
