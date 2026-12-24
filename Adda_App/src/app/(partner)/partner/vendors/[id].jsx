import { useState } from 'react';
import { Image, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar, Badge, Button, ErrorState, Hint, KeyValue, LoadingList, T, TextLink } from '../../../../components/ui';
import { ActionRow, KVBlock, PartnerScreen, PCard, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { lineOfBusinessLabel } from '../../../../lib/cashfree';
import { formatDate, formatDateTime, money, timeAgo, titleCase } from '../../../../lib/format';
import { adminLabel, formatPercent, KYC_DOC_FIELDS, kycLabel, kycTone, PAYOUT_DOC_STATUS, PAYOUT_STATUS } from '../../../../lib/partnerVendors';
import { colors } from '../../../../theme';

const spacedAadhaar = (a) => String(a || '').replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 ');

/** Small stat tile (3 per row at 360 px). */
function Stat({ label, value }) {
  return (
    <View style={s.stat}>
      <T size={10.5} weight="bold" color={colors.muted} numberOfLines={1}>
        {label.toUpperCase()}
      </T>
      <T size={15} weight="extrabold" color={colors.navy} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
        {value}
      </T>
    </View>
  );
}

/** One private KYC document: thumbnail (image) or PDF tile; tapping opens the full file (signed link, ~15 min). */
function DocTile({ label, doc }) {
  const href = doc?.url ? absoluteUrl(doc.url) : null;
  const pdf = doc?.mimeType === 'application/pdf';
  const body = (
    <View style={{ gap: 6, flex: 1, minWidth: 0 }}>
      <View style={[s.docBox, !href && s.docEmpty]}>
        {href && !pdf ? <Image source={{ uri: href }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={label} /> : <Ionicons name={href ? 'document-text-outline' : 'image-outline'} size={24} color={href ? colors.danger : colors.subtle} />}
      </View>
      <T weight="semibold" size={11} color={colors.textSoft} numberOfLines={2} style={{ textAlign: 'center' }}>
        {label}
      </T>
      <T size={10.5} color={href ? colors.link : colors.subtle} style={{ textAlign: 'center' }}>
        {href ? (pdf ? 'Open PDF' : 'Open full size') : 'Not uploaded'}
      </T>
    </View>
  );
  if (!href) return <View style={{ flex: 1, minWidth: 0 }}>{body}</View>;
  return (
    <Pressable onPress={() => Linking.openURL(href).catch(() => {})} accessibilityRole="link" accessibilityLabel={`Open ${label} full size`} style={({ pressed }) => [{ flex: 1, minWidth: 0, minHeight: 44 }, pressed && { opacity: 0.8 }]} testID={`partner-vendors-doc-${label}`}>
      {body}
    </Pressable>
  );
}

/** Decrypted KYC numbers. Held only in this sheet's props; closing it clears them. */
function RevealedSheet({ data, onClose }) {
  const insets = useSafeAreaInsets();
  if (!data) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={s.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[s.sheet, { paddingBottom: 16 + insets.bottom }]} accessibilityViewIsModal testID="partner-vendors-revealed">
          <T weight="extrabold" size={16} color={colors.navy}>
            Full KYC details
          </T>
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            This view was written to the audit log. Nothing is saved — closing this clears it. Long-press a value to copy it.
          </T>
          <View>
            <KeyValue label="PAN" value={data.pan || '—'} />
            <KeyValue label="Aadhaar" value={data.aadhaar ? spacedAadhaar(data.aadhaar) : '—'} />
            <KeyValue label="Bank account" value={data.bankAccountNumber || '—'} />
            <KeyValue label="Mobile" value={data.phone || '—'} />
          </View>
          <Button title="Hide" icon="eye-off-outline" variant="alt" onPress={onClose} testID="partner-vendors-revealed-close" />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * Partner → Vendors → one vendor (Master Admin VendorDetail, vendors.view): account, business, masked KYC, private
 * documents, rates / Cashfree / partner share (read-only — owner only), bookings & commission. With vendors.manage:
 * enter / edit KYC, reject KYC, and the audited "Reveal full details". Approving KYC is owner-only and not offered.
 */
export default function PartnerVendor() {
  const { id } = useLocalSearchParams();
  const { canManage, canView } = useAuth();
  const manage = canManage('vendors');
  const q = useApi(`/platform/vendors/${id}`);
  const [ask, sheet] = useTextPrompt();
  const [revealed, setRevealed] = useState(null);
  const base = `/platform/vendors/${id}`;
  const [reject, rejecting] = usePartnerAction((note) => api(`${base}/kyc`, { method: 'POST', body: { decision: 'rejected', note } }), { success: 'KYC rejected. The vendor was told what to fix.', onDone: q.reload });
  const [reveal, revealing] = usePartnerAction((reason) => api(`${base}/reveal`, { method: 'POST', body: { reason } }), { onDone: (r) => r && setRevealed({ id, data: r }) });

  const d = q.data;
  const u = d?.user;
  const p = d?.profile;
  const status = p?.kycStatus || 'not_submitted';
  const pricing = d?.pricing || p?.pricing;
  const settlement = d?.settlement;
  const counts = d?.counts || {};
  const po = d?.payout || { status: 'not_created', available: false };
  const [poLabel, poTone] = PAYOUT_STATUS[po.status] || [titleCase(po.status || ''), 'neutral'];
  const share = d?.subAdminShare;
  const hasNumbers = Boolean(p?.pan || p?.aadhaar || p?.bankAccount);
  const canEnterKyc = manage && d?.kycAvailable && status !== 'approved';
  const canReject = manage && ['pending', 'approved'].includes(status);
  const canReveal = manage && d?.kycAvailable && hasNumbers;
  const name = p?.businessName || u?.name || 'Vendor';

  const askReject = () =>
    ask({
      title: 'Reject KYC',
      message: status === 'approved' ? 'The vendor loses verified status and can’t post new listings or ads until KYC is approved again.' : 'The vendor can correct the details and submit again.',
      label: 'What needs to change (sent to the vendor)',
      placeholder: 'e.g. Aadhaar back photo is blurred — please upload a clear photo',
      confirmText: 'Reject KYC',
      destructive: true,
    }).then((v) => v && reject(v));
  const askReveal = () => ask({ title: 'Reveal full KYC details', message: 'PAN, Aadhaar, bank account and mobile are shown once and not saved. Your reason is written to the audit log.', label: 'Reason', placeholder: 'e.g. Matching PAN number against the uploaded card', confirmText: 'Reveal' }).then((v) => v && reveal(v));

  return (
    <PartnerScreen area="vendors" title={name} fallback="/partner/vendors" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !d ? <LoadingList rows={4} card={120} /> : null}
      {q.error && !d ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {d ? (
        <View style={{ gap: 12 }} testID="partner-vendors-detail">
          <PCard>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Avatar name={u?.name} size={48} />
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <T weight="bold" size={15} color={colors.navy} numberOfLines={2}>
                  {u?.name || 'Unnamed'}
                </T>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <Badge status={u?.status} />
                  <Badge label="Vendor" tone="info" />
                  <Badge label={kycLabel(status)} tone={kycTone(status)} />
                </View>
              </View>
            </View>
            <T size={12} color={colors.muted}>{`Joined ${formatDate(u?.createdAt)} · last sign-in ${u?.lastLoginAt ? timeAgo(u.lastLoginAt) : 'never'}`}</T>
          </PCard>

          {!d.kycAvailable ? <Hint tone="amber" icon="alert-circle-outline">Vendor verification isn’t available on this server (no KYC encryption key), so KYC can’t be entered and full details can’t be revealed. Ask the server administrator.</Hint> : null}
          {status === 'not_submitted' ? <Hint>KYC not submitted. Until KYC is approved this vendor can’t post property or service listings or run ads.</Hint> : null}
          {status === 'pending' ? <Hint tone="amber" icon="hourglass-outline">KYC is waiting for the platform owner’s review. Only the owner approves KYC, because approval creates the vendor’s Cashfree payout account.</Hint> : null}
          {status === 'rejected' ? <Hint tone="coral" icon="close-circle-outline">{`KYC rejected: ${p?.kycNote || 'no note recorded.'}${p?.reviewedAt ? ` · ${formatDateTime(p.reviewedAt)}` : ''}`}</Hint> : null}

          {manage ? (
            <ActionRow>
              {canEnterKyc ? <Button key="kyc" small variant="outline" icon="id-card-outline" title={status === 'not_submitted' ? 'Enter KYC details' : 'Edit KYC details'} onPress={() => router.push({ pathname: '/partner/vendors/kyc', params: { id } })} style={s.action} testID="partner-vendors-kyc-open" /> : null}
              {canReveal ? <Button key="rv" small variant="alt" icon="eye-outline" title="Reveal full details" loading={revealing} onPress={askReveal} style={s.action} testID="partner-vendors-reveal" /> : null}
              {canReject ? <Button key="rj" small variant="danger" icon="close-outline" title="Reject KYC" loading={rejecting} onPress={askReject} style={s.action} testID="partner-vendors-reject" /> : null}
            </ActionRow>
          ) : (
            <ViewOnlyNote area="vendors" what="enter KYC, reject KYC or reveal full details" />
          )}
          {manage && !hasNumbers && d.kycAvailable ? (
            <T size={11.5} color={colors.muted}>
              Reveal full details appears once KYC details have been submitted.
            </T>
          ) : null}

          <PCard testID="partner-vendors-counts">
            <T weight="bold" size={14} color={colors.navy}>
              Activity
            </T>
            <View style={s.grid}>
              <Stat label="Properties" value={String(counts.properties ?? 0)} />
              <Stat label="Services" value={String(counts.services ?? 0)} />
              <Stat label="Bookings" value={String(counts.bookings ?? 0)} />
              <Stat label="Products" value={String(counts.products ?? 0)} />
              <Stat label="Orders" value={String(counts.orders ?? 0)} />
              <Stat label="Ads" value={String(counts.ads ?? 0)} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
              {canView('orders') ? <TextLink title="Product orders" onPress={() => router.push({ pathname: '/partner/orders', params: { vendorId: u._id } })} /> : null}
              {canView('listings') ? <TextLink title="Product moderation" onPress={() => router.push({ pathname: '/partner/listings', params: { kind: 'product' } })} /> : null}
            </View>
          </PCard>

          <PCard testID="partner-vendors-settlement">
            <T weight="bold" size={14} color={colors.navy}>
              Bookings & commission
            </T>
            <View>
              <KeyValue label="Paid bookings" value={String(settlement?.paidBookings ?? 0)} />
              <KeyValue label="Cash collected" value={money(settlement?.cashCollectedPaise)} />
              <KeyValue label="Commission" value={money(settlement?.commissionPaise)} />
              <KeyValue label="Member discounts" value={money(settlement?.memberDiscountsPaise)} />
              <KeyValue label="Vendor earnings" value={money(settlement?.vendorEarningsPaise)} />
              <KeyValue label="NIVASA net" value={money(settlement?.netToPlatformPaise)} strong valueColor={(settlement?.netToPlatformPaise || 0) < 0 ? colors.danger : colors.navy} />
            </View>
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              Fixed when the vendor records cash for a completed booking. NIVASA net = commission − member discounts; the vendor collects the cash, so this is what they owe NIVASA.
            </T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
              {canView('earnings') ? <TextLink title="View earnings" onPress={() => router.push({ pathname: '/partner/earnings', params: { vendorId: u._id } })} /> : null}
              {canView('service_bookings') ? <TextLink title="View service bookings" onPress={() => router.push({ pathname: '/partner/service-bookings', params: { vendorId: u._id } })} /> : null}
            </View>
          </PCard>

          <KVBlock
            title="NIVASA rates"
            rows={[
              ['Commission', formatPercent(pricing?.commissionPercent)],
              ['Member discount', pricing?.memberDiscountPercent ? `${formatPercent(pricing.memberDiscountPercent)} of commission` : 'None'],
            ]}
          >
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              Members pay the vendor’s own prices. NIVASA’s commission comes out of the vendor’s share; the member discount is a share of that commission. Only the platform owner changes the rates.
            </T>
          </KVBlock>

          {share ? (
            <KVBlock
              title="Your partner share"
              rows={[
                ['Share of NIVASA net', formatPercent(share.sharePercent)],
                ['Earned from this vendor', money(share.earnedPaise)],
              ]}
            >
              <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
                {`Added by ${share.subAdmin?.name || 'a partner'}. The share is paid by NIVASA out of its own commission — never from the vendor or the member. Set by the platform owner; a change applies to payments recorded after it.`}
              </T>
            </KVBlock>
          ) : null}

          <PCard testID="partner-vendors-shop">
            <T weight="bold" size={14} color={colors.navy}>
              Shop
            </T>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={s.logo}>
                {p?.shop?.logo?.url ? <Image source={{ uri: absoluteUrl(p.shop.logo.url) }} style={{ width: 48, height: 48 }} accessibilityLabel={`${p?.shop?.name || 'Shop'} logo`} /> : <Ionicons name="storefront-outline" size={22} color={colors.goldDark} />}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T weight="bold" size={13.5} color={p?.shop?.name ? colors.navy : colors.subtle} numberOfLines={2}>
                  {p?.shop?.name || 'No shop name yet'}
                </T>
                <T size={11.5} color={colors.muted}>
                  {p?.shop?.logo?.url ? 'Shown with the vendor’s services' : 'No logo uploaded'}
                </T>
              </View>
            </View>
            <KeyValue label="Location" value={p?.shop?.location ? p.shop.location.label || `${Number(p.shop.location.lat).toFixed(5)}, ${Number(p.shop.location.lng).toFixed(5)}` : 'Not set — not in members’ “near me” search'} />
            <T size={11.5} color={colors.muted}>
              The vendor sets the shop name, logo and location in the app (Shop settings).
            </T>
          </PCard>

          <PCard testID="partner-vendors-payout">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <T weight="bold" size={14} color={colors.navy} style={{ flexShrink: 1 }}>
                Cashfree payout account
              </T>
              <Badge label={poLabel} tone={poTone} />
            </View>
            {po.ready ? (
              <T size={12} color={colors.green}>
                Members can pay this vendor online.
              </T>
            ) : null}
            {!po.available ? <Hint tone="amber" icon="alert-circle-outline">Cashfree is not configured on the server, so payout accounts can’t be created and members can only pay this vendor in cash.</Hint> : null}
            <View>
              {po.cfVendorId ? <KeyValue label="Cashfree vendor id" value={po.cfVendorId} /> : null}
              {po.providerStatus ? <KeyValue label="Provider status" value={po.providerStatus} /> : null}
              {po.message ? <KeyValue label="Message" value={po.message} /> : null}
              {po.updatedAt ? <KeyValue label="Last updated" value={formatDateTime(po.updatedAt)} /> : null}
              <KeyValue label="Line of business" value={p?.lineOfBusiness ? lineOfBusinessLabel(p.lineOfBusiness) : 'Not chosen — Cashfree needs it'} valueColor={p?.lineOfBusiness ? undefined : colors.amber} />
              <KeyValue label="GSTIN" value={p?.gstin || 'Not given'} />
              <KeyValue label="Account email" value={u?.hasEmail ? u.email : 'Missing — Cashfree needs it'} valueColor={u?.hasEmail ? undefined : colors.amber} />
            </View>
            {po.documents?.length ? (
              <View style={{ gap: 6 }}>
                <T size={10.5} weight="bold" color={colors.muted}>
                  DOCUMENTS SENT TO CASHFREE
                </T>
                {po.documents.map((doc) => {
                  const [l, t] = PAYOUT_DOC_STATUS[doc.status] || [titleCase(doc.status || 'sent'), 'neutral'];
                  return (
                    <View key={doc.docType} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <T size={12} weight="semibold" color={colors.textSoft}>
                        {doc.docType === 'PAN' ? 'PAN card' : titleCase(String(doc.docType || '').toLowerCase())}
                      </T>
                      <Badge label={l} tone={t} />
                      {doc.remarks ? (
                        <T size={11.5} color={colors.danger} style={{ flexBasis: '100%' }}>
                          {doc.remarks}
                        </T>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              Created when the owner approves KYC: name, email, mobile, bank account, PAN, line of business and GSTIN go to Cashfree. Online payments to this vendor need an active account; until then members pay cash. Only the platform owner creates, refreshes or edits it.
            </T>
          </PCard>

          <KVBlock
            title="Account"
            rows={[
              ['Mobile', u?.phone || '—'],
              ['Email', u?.email || 'Not set'],
              ['Joined', formatDate(u?.createdAt)],
              ['Last sign-in', u?.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'],
              ['Added by', d.addedBy ? adminLabel(d.addedBy) : 'Self sign-up in the app'],
            ]}
          >
            {canView('members') ? <TextLink title="Open account profile" onPress={() => router.push(`/partner/members/${u._id}`)} /> : null}
          </KVBlock>

          <KVBlock
            title="Business"
            rows={[
              ['Business name', p?.businessName],
              ['Type', p?.businessType ? titleCase(p.businessType) : null],
              ['Line of business', p?.lineOfBusiness ? lineOfBusinessLabel(p.lineOfBusiness) : null],
              ['GSTIN', p?.gstin],
              ['City', p?.city],
              ['Address', p?.address],
              ['KYC submitted', p?.submittedAt ? formatDateTime(p.submittedAt) : 'Not yet'],
              ['KYC entered by', d.kycEnteredBy ? adminLabel(d.kycEnteredBy) : p?.submittedAt ? 'The vendor (in the app)' : '—'],
              ['Reviewed', p?.reviewedAt ? formatDateTime(p.reviewedAt) : '—'],
              ['Consent given', p?.consentAt ? formatDateTime(p.consentAt) : '—'],
              ['Review note', p?.kycNote],
            ]}
          />

          <KVBlock
            title="Identity & bank (masked)"
            rows={[
              ['PAN', p?.pan || '—'],
              ['Aadhaar', p?.aadhaar || '—'],
              ['Account holder', p?.bankAccountHolder],
              ['Account number', p?.bankAccount || '—'],
              ['IFSC', p?.bankIfsc || '—'],
              ['Bank', p?.bankName],
            ]}
          >
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              Numbers are stored encrypted. Reveal full details asks for a reason and writes who viewed them, and why, to the audit log.
            </T>
          </KVBlock>

          <PCard testID="partner-vendors-documents">
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <T weight="bold" size={14} color={colors.navy}>
                Documents
              </T>
              <TextLink title="Refresh links" size={12} onPress={q.reload} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {KYC_DOC_FIELDS.map(([key, label]) => (
                <DocTile key={key} label={label} doc={p?.documents?.[key]} />
              ))}
            </View>
            <T size={11.5} color={colors.muted}>
              Private files. Links expire after 15 minutes — use Refresh links if one stops opening.
            </T>
          </PCard>
        </View>
      ) : null}
      <RevealedSheet data={revealed?.id === id ? revealed.data : null} onClose={() => setRevealed(null)} />
      {sheet}
    </PartnerScreen>
  );
}

const s = StyleSheet.create({
  action: { minHeight: 44 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: { flexGrow: 1, flexBasis: '30%', minWidth: 0, backgroundColor: colors.inputBg, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 10, gap: 2 },
  docBox: { width: '100%', aspectRatio: 4 / 3, borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: colors.inputBorder, backgroundColor: colors.inputBg, alignItems: 'center', justifyContent: 'center' },
  docEmpty: { borderStyle: 'dashed' },
  logo: { width: 48, height: 48, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.goldLight, alignItems: 'center', justifyContent: 'center' },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12 },
});
