import { useState } from 'react';
import { Image, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, EmptyState, T } from '../../../../components/ui';
import { CardHead, ListFilters, PagedList, PartnerScreen, PCard, usePagedList, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { absoluteUrl } from '../../../../lib/api';
import { timeAgo } from '../../../../lib/format';
import { adminRoleLabel, formatPercent, kycLabel, kycTone } from '../../../../lib/partnerVendors';
import { colors } from '../../../../theme';

const TABS = [
  { value: 'pending', label: 'Pending review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'not_submitted', label: 'Not submitted' },
  { value: '', label: 'All' },
];
const EMPTY = {
  pending: ['No KYC waiting for review', 'When a vendor submits PAN, Aadhaar and bank details they appear here.'],
  approved: ['No approved vendors yet', undefined],
  rejected: ['No rejected KYC', undefined],
  not_submitted: ['Every vendor has submitted KYC', undefined],
  '': ['No vendors yet', 'Vendors sign up in the app, or you can add one here with “Add vendor”.'],
};

/**
 * Partner → Vendors (Master Admin → Vendors, permission vendors.view): vendor accounts and the KYC review queue
 * (GET /platform/vendors?kycStatus&q). "Add vendor" needs vendors.manage.
 */
export default function PartnerVendors() {
  const { canManage } = useAuth();
  const manage = canManage('vendors');
  const [kycStatus, setKycStatus] = useState('pending');
  const [q, setQ] = useState('');
  const list = usePagedList('/platform/vendors', { kycStatus, q, sort: kycStatus === 'pending' ? 'submittedAt' : '-submittedAt' });
  const [emptyTitle, emptyMessage] = q ? ['No vendors match', 'Try a different name, business or mobile number.'] : EMPTY[kycStatus];
  return (
    <PartnerScreen area="vendors" title="Vendors" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
        Businesses and individuals who list properties, services and products. Only vendors with approved KYC can post listings or run ads.
      </T>
      {manage ? <Button title="Add vendor" icon="person-add-outline" variant="brand" onPress={() => router.push('/partner/vendors/new')} testID="partner-vendors-add" /> : <ViewOnlyNote area="vendors" what="add vendors or enter KYC" />}
      <ListFilters search={q} onSearch={setQ} placeholder="Name, business or mobile" filters={TABS} value={kycStatus} onChange={setKycStatus} />
      <PagedList
        list={list}
        empty={<EmptyState icon="id-card-outline" title={emptyTitle} message={emptyMessage} />}
        renderItem={(v) => (
          <PCard onPress={() => router.push(`/partner/vendors/${v._id}`)} testID={`partner-vendors-row-${v._id}`}>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <View style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: colors.goldLight, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
                {v.shopLogoUrl ? (
                  <Image source={{ uri: absoluteUrl(v.shopLogoUrl) }} style={{ width: 40, height: 40 }} accessibilityLabel={`${v.shopName || v.name || 'Shop'} logo`} />
                ) : (
                  <T weight="extrabold" size={15} color={colors.goldDark}>
                    {(v.shopName || v.businessName || v.name || '?').trim().charAt(0).toUpperCase()}
                  </T>
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <CardHead
                  title={v.name || 'Unnamed'}
                  chevron
                  lines={[
                    [v.shopName || v.businessName, v.city].filter(Boolean).join(' · ') || 'No shop name',
                    `${v.phone || 'No mobile'} · ${v.submittedAt ? `submitted ${timeAgo(v.submittedAt)}` : `joined ${timeAgo(v.createdAt)}`}`,
                    `${formatPercent(v.pricing?.commissionPercent)} commission · ${v.pricing?.memberDiscountPercent ? `${formatPercent(v.pricing.memberDiscountPercent)} back to members` : 'no member discount'}`,
                  ]}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  <Badge label={kycLabel(v.kycStatus)} tone={kycTone(v.kycStatus)} />
                  {v.status && v.status !== 'active' ? <Badge label={`Account ${String(v.status).replace('_', ' ')}`} tone="danger" /> : null}
                  <Badge label={v.addedBy ? `Added by ${v.addedBy.name || 'admin'} (${adminRoleLabel(v.addedBy.role)})` : 'Self sign-up'} tone={v.addedBy ? 'info' : 'neutral'} style={{ maxWidth: '100%' }} />
                </View>
              </View>
            </View>
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
