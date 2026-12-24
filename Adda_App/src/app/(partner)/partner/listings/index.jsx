import { useCallback, useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Badge, Button, Chips, EmptyState, T, ToggleRow } from '../../../../components/ui';
import { ActionRow, PagedList, PartnerScreen, PCard, usePagedList, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { absoluteUrl } from '../../../../lib/api';
import { timeAgo, titleCase } from '../../../../lib/format';
import { DECISION, describeListing, kindPlural, LISTING_KINDS, listingDecisions, listingOwner, plural, priceText, rememberItems, takeStale, useModerate } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const STATUSES = ['pending', 'approved', 'rejected', 'removed'].map((s) => ({ value: s, label: titleCase(s) }));
const SCOPES = [
  { value: '', label: 'All listings' },
  { value: 'independent', label: 'Independent (no society)' },
];
const KINDS = LISTING_KINDS.map((k) => k.value);
const OWNER_LABEL = { property: 'Vendor', marketplace: 'Seller', service: 'Vendor', product: 'Vendor' };

/**
 * Listings moderation (Master Admin → Listings, permission listings.view; approve / reject / remove need listings.manage).
 * Property listings, services and products from verified vendors, and marketplace listings from members, across Nivasa.
 * GET /platform/listings (kind, status, scope, reported), POST /platform/listings/:kind/:id/moderate.
 */
export default function PartnerListings() {
  const params = useLocalSearchParams();
  const { canManage } = useAuth();
  const manage = canManage('listings');
  // ?kind=product (linked from a vendor's page) opens that tab.
  const [kind, setKind] = useState(KINDS.includes(params.kind) ? params.kind : 'property');
  const [status, setStatus] = useState('pending');
  const [scope, setScope] = useState('');
  const [reported, setReported] = useState(false);
  const list = usePagedList('/platform/listings', { kind, status, scope: kind !== 'product' ? scope : '', reported: reported ? 'true' : '', sort: reported ? '-reportCount' : '-createdAt' });
  useEffect(() => rememberItems('listings', list.items.map((l) => ({ ...l, _kind: kind }))), [list.items, kind]);
  const { reload } = list;
  useFocusEffect(
    useCallback(() => {
      if (takeStale('listings')) reload();
    }, [reload]),
  );
  const moderate = useModerate(kind, list.reload);

  return (
    <PartnerScreen area="listings" title="Listings moderation" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        Property listings, services and products from verified vendors, and marketplace listings from members, across Nivasa
      </T>
      <Chips options={LISTING_KINDS} value={kind} onChange={setKind} />
      <Chips options={STATUSES} value={status} onChange={setStatus} />
      {kind !== 'product' ? <Chips options={SCOPES} value={scope} onChange={setScope} /> : null}
      <ToggleRow label="Reported only" value={reported} onChange={setReported} />
      <ViewOnlyNote area="listings" what="approve, reject or remove listings" />
      <PagedList
        list={list}
        empty={<EmptyState icon={LISTING_KINDS.find((k) => k.value === kind)?.icon} title={`No ${status} ${kindPlural(kind)}`} message={status === 'pending' ? 'New listings that need review appear here.' : undefined} />}
        renderItem={(l) => {
          const owner = listingOwner(l);
          const where = [l.locality || l.serviceArea, l.city].filter(Boolean).join(', ');
          return (
            <PCard onPress={() => router.push(`/partner/listings/${l._id}`)} testID={`partner-listing-${l._id}`}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                {l.photos?.[0]?.url ? <Image source={{ uri: absoluteUrl(l.photos[0].url) }} style={styles.thumb} accessibilityIgnoresInvertColors /> : <View style={[styles.thumb, styles.thumbEmpty]}><Ionicons name={LISTING_KINDS.find((k) => k.value === kind)?.icon || 'pricetag-outline'} size={18} color={colors.subtle} /></View>}
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
                    {l.title}
                  </T>
                  <T size={12} color={colors.muted} numberOfLines={2}>
                    {[describeListing(l, kind), where].filter(Boolean).join(' · ')}
                  </T>
                  <T size={12} color={colors.muted} numberOfLines={1}>
                    {`${OWNER_LABEL[kind]}: ${owner?.name || '—'}${kind === 'product' && owner?.phone ? ` · ${owner.phone}` : ''}`}
                  </T>
                  {kind !== 'product' ? (
                    <T size={12} color={colors.muted} numberOfLines={1}>
                      {l.society?.name || 'Independent'}
                    </T>
                  ) : null}
                  <T size={11.5} color={colors.subtle}>{`Posted ${timeAgo(l.createdAt)}`}</T>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.subtle} style={{ marginTop: 2 }} />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <Badge status={l.moderationStatus} />
                {l.reportCount > 0 ? <Badge tone="danger" label={plural(l.reportCount, 'report')} /> : null}
                {kind === 'product' ? l.stock > 0 ? <Badge tone="neutral" label={`${l.stock.toLocaleString('en-IN')} in stock`} /> : <Badge tone="danger" label="Out of stock" /> : null}
                <T weight="extrabold" size={13} color={colors.text} style={{ marginLeft: 'auto' }}>
                  {`${priceText(l, kind)}${kind === 'property' && l.listingType === 'rent' ? '/mo' : ''}${kind === 'product' && l.unit ? ` per ${l.unit}` : ''}`}
                </T>
              </View>
              <ActionRow>
                {listingDecisions(l, manage).map((d) => (
                  <Button key={d} small variant={DECISION[d][1]} title={DECISION[d][0]} loading={moderate.busyId === `${l._id}:${d}`} onPress={() => moderate.start(l, d)} accessibilityLabel={`${DECISION[d][0]} ${l.title}`} testID={`partner-listing-${d}`} />
                ))}
              </ActionRow>
            </PCard>
          );
        }}
      />
      {moderate.sheet}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  thumb: { width: 48, height: 48, borderRadius: 12, backgroundColor: colors.divider },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
});
