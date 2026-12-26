import { useState } from 'react';
import { Image, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Badge, Button, Chips, ErrorState, Field, Hint, KeyValue, LoadingList, T, TextLink, ToggleRow } from '../../../../components/ui';
import { ActionRow, CardHead, confirmThen, KVBlock, PartnerScreen, PCard, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { formatDate, money, timeAgo, titleCase } from '../../../../lib/format';
import { isValidEmail, isValidPhone, normalizePhone, phoneInput, PHONE_INPUT_MAX } from '../../../../lib/validation';
import { lineOfBusinessLabel } from '../../../../lib/cashfree';
import { SOCIETY_KYC_STATUS, SOCIETY_PAYOUT_STATUS } from '../../../../lib/societyPayout';
import { SocietyPhotosCard } from '../../../../components/SocietyPhotos';
import { colors } from '../../../../theme';

/** Same roles / wording as Master Admin (Admin_Panel/src/lib/roles.js). */
const ROLE_LABELS = { admin: 'Admin', secretary: 'Secretary', treasurer: 'Treasurer', manager: 'Manager', committee: 'Committee member' };
const ROLE_DESCRIPTIONS = {
  admin: 'Full access to every module, staff and settings.',
  secretary: 'Residents, complaints, community, facilities, notices, listings, reports; read-only finance.',
  treasurer: 'Billing, payments, expenses, ledger and reports; read-only residents.',
  manager: 'Complaints, facilities, service requests, community and listings.',
  committee: 'Read-only overview, notices, finance and reports.',
};

const PROPERTY_TYPES = { building: 'Building', plot: 'Plot' };
const REGISTRATION_STATUS = { registered: 'Registered', unregistered: 'Unregistered' };

const SETTLEMENT_MODES = [
  ['none', 'None (not verified)'],
  ['razorpay_route', 'Razorpay Route (linked account)'],
  ['society_merchant', 'Society’s own merchant account'],
  ['cashfree_split', 'Cashfree Easy Split → society bank'],
  ['platform_collect', 'Collected by NIVASA, settled manually'],
];
const SETTLEMENT_HELP = {
  cashfree_split: 'Residents pay through Cashfree and each payment is split straight to the society’s bank account (the society’s Cashfree Easy Split vendor). NIVASA keeps nothing.',
  platform_collect: 'Residents pay into NIVASA’s Cashfree account; NIVASA pays the society outside the app. Use only when that arrangement is agreed in writing.',
};
const modeLabel = (m) => (SETTLEMENT_MODES.find(([k]) => k === m) || SETTLEMENT_MODES[0])[1];
const osmUrl = (loc) => `https://www.openstreetmap.org/?mlat=${Number(loc.lat).toFixed(6)}&mlon=${Number(loc.lng).toFixed(6)}#map=17/${Number(loc.lat).toFixed(6)}/${Number(loc.lng).toFixed(6)}`;

/**
 * One society (Master Admin → Societies → society, permission societies.view). With societies.manage: suspend /
 * reactivate, add a society admin / staff, issue a staff password reset link, online payment settings and the ₹50
 * joining bonus switch. The society workspace (society-admin screens) is not in the app yet.
 */
export default function PartnerSociety() {
  const { id } = useLocalSearchParams();
  const { canManage, canView } = useAuth();
  const manage = canManage('societies');
  const q = useApi(`/platform/societies/${id}`);
  const s = q.data;
  const [ask, sheet] = useTextPrompt();
  const [modal, setModal] = useState(null);
  const [suspend, suspending] = usePartnerAction((reason) => api(`/platform/societies/${id}/suspend`, { method: 'POST', body: { reason } }), { success: 'Society suspended', onDone: q.reload });
  const [reactivate, reactivating] = usePartnerAction(() => api(`/platform/societies/${id}/reactivate`, { method: 'POST', body: {} }), { success: 'Society reactivated', onDone: q.reload });
  const [reset] = usePartnerAction((st) => api(`/platform/staff/${st._id}/reset-link`, { method: 'POST' }).then((r) => ({ ...r, st })), {
    onDone: (r) => r && setModal({ type: 'link', email: r.st.user?.email, link: r.setupLink, emailed: false, hours: r.expiresInHours || 24 }),
  });
  const [resettingId, setResettingId] = useState(null);
  const fs = s?.financeSummary || {};
  const place = s ? [s.area, s.city, s.state].filter(Boolean).join(', ') : '';

  const askSuspend = () =>
    ask({ title: `Suspend ${s.name}`, message: 'Staff keep read-only access; all changes and resident features are blocked until you reactivate it.', label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: 'Suspend society', destructive: true }).then((v) => v && suspend(v));
  const askReactivate = () => confirmThen({ title: `Reactivate ${s.name}`, message: 'Staff and residents regain full access.', confirmText: 'Reactivate' }, reactivate);
  const askReset = (st) =>
    confirmThen({ title: 'Issue password reset link', message: `${st.user?.name || 'This person'} will be signed out everywhere and gets a link (valid 24 hours) to set a new password.`, confirmText: 'Issue link', destructive: true }, async () => {
      setResettingId(st._id);
      try {
        await reset(st);
      } finally {
        setResettingId(null);
      }
    });

  return (
    <PartnerScreen area="societies" title={s?.name || 'Society'} fallback="/partner/societies" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !s ? <LoadingList rows={4} card={110} /> : null}
      {q.error && !s ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {s ? (
        <View style={{ gap: 12 }} testID="partner-society">
          <PCard>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              {s.logo?.url ? (
                <Image source={{ uri: absoluteUrl(s.logo.url) }} style={styles.logo} resizeMode="contain" accessibilityLabel={`${s.name} logo`} />
              ) : (
                <View style={[styles.logo, { alignItems: 'center', justifyContent: 'center' }]}>
                  <Ionicons name="business-outline" size={24} color={colors.subtle} />
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <T weight="extrabold" size={15} color={colors.navy} numberOfLines={2}>
                  {s.name}
                </T>
                <T size={12} color={colors.muted} numberOfLines={2}>{`${s.code}${place ? ` · ${place}` : ''}`}</T>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  <Badge status={s.status} />
                  {!s.logo?.url ? <Badge tone="neutral" label="No logo uploaded" /> : null}
                </View>
              </View>
            </View>
          </PCard>

          {s.status === 'suspended' ? <Hint tone="coral" icon="ban-outline">{`Suspended: ${s.suspendedReason || 'No reason recorded.'} Staff can view records but can’t make changes; residents can’t use society features.`}</Hint> : null}

          {manage ? (
            <ActionRow>
              <Button key="admin" small style={{ minHeight: 44 }} variant="outline" icon="person-add-outline" title="Add admin" onPress={() => setModal({ type: 'admin' })} testID="partner-society-add-admin" />
              {s.status === 'active' ? (
                <Button key="sus" small style={{ minHeight: 44 }} variant="danger" icon="ban-outline" title="Suspend" loading={suspending} onPress={askSuspend} testID="partner-society-suspend" />
              ) : (
                <Button key="re" small style={{ minHeight: 44 }} variant="brand" icon="play-outline" title="Reactivate" loading={reactivating} onPress={askReactivate} testID="partner-society-reactivate" />
              )}
            </ActionRow>
          ) : null}

          <View style={styles.metrics}>
            <Metric icon="people-outline" label="Residents" value={String(s.residentCount || 0)} footer={`${s.staff?.length || 0} staff accounts`} />
            <Metric icon="document-text-outline" label="Invoices" value={String(fs.invoices || 0)} footer="Raised to date" />
            <Metric icon="trending-up-outline" label="Collected" value={money(fs.collectedPaise || 0)} footer={fs.billedPaise ? `${Math.round(((fs.collectedPaise || 0) / fs.billedPaise) * 100)}% of billed` : 'Nothing billed yet'} />
            <Metric icon="hourglass-outline" label="Outstanding" value={money((fs.billedPaise || 0) - (fs.collectedPaise || 0))} footer={`Billed ${money(fs.billedPaise || 0)}`} />
          </View>

          {manage ? <Hint icon="desktop-outline">Society workspace (residents, billing, payments, complaints and the other society-admin screens) is coming to the app soon — use Master Admin on a computer to manage inside this society.</Hint> : null}

          <PCard testID="partner-society-staff">
            <T weight="bold" size={14} color={colors.navy}>
              Staff
            </T>
            {s.staff?.length ? (
              s.staff.map((st) => {
                const access = st.status === 'disabled' ? ['disabled', 'Disabled', 'danger'] : st.user?.status === 'pending_setup' ? ['pending', 'Setup pending', 'warning'] : st.user?.status === 'disabled' ? ['disabled', 'Account disabled', 'danger'] : ['active', 'Active', 'success'];
                const openable = canView('members') && st.user?._id;
                return (
                  <View key={st._id} style={styles.staffRow} testID={`partner-society-staff-${st._id}`}>
                    <Pressable disabled={!openable} onPress={() => router.push(`/partner/members/${st.user._id}`)} accessibilityRole={openable ? 'button' : 'text'} style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
                      <CardHead
                        title={st.user?.name || 'Unnamed'}
                        chevron={Boolean(openable)}
                        right={<Badge tone={access[2]} label={access[1]} />}
                        lines={[[st.user?.email, st.user?.phone].filter(Boolean).join(' · '), `${ROLE_LABELS[st.role] || titleCase(st.role || '')} · last sign-in ${st.user?.lastLoginAt ? timeAgo(st.user.lastLoginAt) : 'never'}`]}
                      />
                    </Pressable>
                    {manage ? <Button small variant="alt" icon="key-outline" title="Reset link" loading={resettingId === st._id} onPress={() => askReset(st)} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID={`partner-society-reset-${st._id}`} /> : null}
                  </View>
                );
              })
            ) : (
              <View style={{ gap: 8 }}>
                <T size={12.5} color={colors.muted}>
                  No staff.
                </T>
                {manage ? <Button small variant="outline" title="Add admin" onPress={() => setModal({ type: 'admin' })} style={{ minHeight: 44, alignSelf: 'flex-start' }} /> : null}
              </View>
            )}
          </PCard>

          <SocietyPayoutCard societyId={id} manage={manage && s.status === 'active'} />
          <PaymentsConfig key={`${s._id}-${s.payments?.verifiedAt || ''}`} society={s} onSaved={q.reload} readOnly={!manage} />
          <JoiningBonusConfig society={s} onSaved={q.reload} readOnly={!manage} />

          <SocietyPhotosCard photos={s.photos} testID="partner-society-photos" />

          {s.propertyDetails?.propertyType ? (
            <KVBlock
              title="Property"
              rows={[
                ['Type of property', PROPERTY_TYPES[s.propertyDetails.propertyType] || s.propertyDetails.propertyType],
                ['Registration status', REGISTRATION_STATUS[s.propertyDetails.registrationStatus] || s.propertyDetails.registrationStatus],
                [s.propertyDetails.propertyType === 'plot' ? 'Total plots' : 'Total flats', s.totalUnits ? String(s.totalUnits) : '—'],
                ...(s.propertyDetails.propertyType === 'plot' ? [] : [['Total buildings', s.propertyDetails.totalBuildings ? String(s.propertyDetails.totalBuildings) : '—'], ['Total floors', s.propertyDetails.totalFloors ? String(s.propertyDetails.totalFloors) : '—']]),
                ['Chief promoter', s.propertyDetails.chiefPromoter?.name],
                ['Chief promoter mobile', s.propertyDetails.chiefPromoter?.phone],
                ['Builder / developer', s.propertyDetails.builder?.name || 'None given'],
                ['Builder mobile', s.propertyDetails.builder?.phone],
              ]}
            >
              {s.layoutPlan?.url ? <TextLink title="Open sanctioned layout plan" onPress={() => Linking.openURL(absoluteUrl(s.layoutPlan.url)).catch(() => {})} size={12.5} /> : null}
            </KVBlock>
          ) : s.layoutPlan?.url ? (
            <PCard>
              <T weight="bold" size={14} color={colors.navy}>
                Sanctioned layout plan
              </T>
              <TextLink title="Open sanctioned layout plan" onPress={() => Linking.openURL(absoluteUrl(s.layoutPlan.url)).catch(() => {})} size={12.5} />
            </PCard>
          ) : null}

          <KVBlock
            title="Profile"
            rows={[
              ['Status', titleCase(s.status || '')],
              ['Address', [s.addressLine, s.area, s.city, s.state, s.pincode].filter(Boolean).join(', ') || '—'],
              ['Phone', s.phone || '—'],
              ['Email', s.email || '—'],
              ['Joined', formatDate(s.createdAt)],
              ['Listings need approval', s.settings?.listingsRequireApproval ? 'Yes' : 'No'],
              ['Bookings need approval', s.settings?.bookingsRequireApproval ? 'Yes' : 'No'],
            ]}
          >
            <View style={{ gap: 2 }} testID="partner-society-location">
              <T size={13} color={colors.muted}>
                Map location
              </T>
              {s.location && Number.isFinite(s.location.lat) ? (
                <>
                  {s.location.label ? <T size={13}>{s.location.label}</T> : null}
                  <T size={12} color={colors.muted} selectable>{`${Number(s.location.lat).toFixed(6)}, ${Number(s.location.lng).toFixed(6)}`}</T>
                  <TextLink title="Open map" onPress={() => Linking.openURL(osmUrl(s.location)).catch(() => {})} size={12.5} />
                </>
              ) : (
                <T size={12.5} color={colors.subtle}>
                  Not set — the society can add it in Society settings
                </T>
              )}
            </View>
          </KVBlock>

          <ViewOnlyNote area="societies" what="suspend societies, add admins or change payment settings" />
        </View>
      ) : null}
      {modal?.type === 'admin' && s ? (
        <AddAdminSheet
          societyId={id}
          onClose={() => setModal(null)}
          onDone={(r, email) => {
            q.reload();
            setModal({ type: 'link', email, link: r.setupLink, emailed: r.emailed, hours: 72 });
          }}
        />
      ) : null}
      {modal?.type === 'link' ? <SetupLinkSheet {...modal} onClose={() => setModal(null)} /> : null}
      {sheet}
    </PartnerScreen>
  );
}

function Metric({ icon, label, value, footer }) {
  return (
    <View style={styles.metric}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ionicons name={icon} size={15} color={colors.goldDark} />
        <T size={11.5} color={colors.muted} numberOfLines={1} style={{ flex: 1 }}>
          {label}
        </T>
      </View>
      <T weight="extrabold" size={16} color={colors.navy} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {value}
      </T>
      <T size={11} color={colors.subtle} numberOfLines={2}>
        {footer}
      </T>
    </View>
  );
}

/**
 * Society payout account (skills/society-payouts): the society's own Cashfree vendor, entered here with
 * societies.manage (Payout KYC screen). Member payments then settle straight to its bank with no commission.
 */
function SocietyPayoutCard({ societyId, manage }) {
  const q = useApi(`/platform/societies/${societyId}/payout-kyc`);
  const d = q.data;
  if (!d) return q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : null;
  const k = d.kyc;
  const po = d.payout;
  const [pl, pt] = SOCIETY_PAYOUT_STATUS[po.status] || [titleCase(po.status || ''), 'neutral'];
  const [kl, kt] = SOCIETY_KYC_STATUS[k.status] || SOCIETY_KYC_STATUS.not_submitted;
  const none = k.status === 'not_submitted';
  return (
    <PCard testID="partner-society-payout">
      <T weight="bold" size={14} color={colors.navy}>
        Society payout account
      </T>
      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={pt} label={pl} />
        <Badge tone={kt} label={kl} />
        <Badge tone="success" label="0% commission" />
      </View>
      {none ? (
        <T size={12} color={colors.muted} style={{ lineHeight: 18 }}>
          Add the society’s PAN, the signatory’s Aadhaar, the society bank account and business details. Once Cashfree verifies them, members’ maintenance and facility payments go straight to the society’s bank.
        </T>
      ) : (
        <>
          <KeyValue label="Registered name" value={k.legalName} />
          <KeyValue label="Line of business" value={lineOfBusinessLabel(k.lineOfBusiness)} />
          <KeyValue label="PAN" value={k.pan} />
          <KeyValue label="Bank account" value={`${k.bankAccount} · ${k.bankIfsc}`} />
          <KeyValue label="Contact" value={[k.contactName, k.contactPhone].filter(Boolean).join(' · ')} />
          {po.message ? <KeyValue label="Cashfree says" value={po.message} /> : null}
          <KeyValue label="Members pay to" value={d.payments.onlineEnabled ? (d.payments.settlementMode === 'cashfree_split' ? d.payments.linkedAccountId : modeLabel(d.payments.settlementMode)) : 'Online payment off'} />
        </>
      )}
      {!po.available ? <Hint tone="amber" icon="warning-outline">Cashfree is not configured on the server yet.</Hint> : null}
      {manage ? <Button small variant="outline" icon={none ? 'add-circle-outline' : 'create-outline'} title={none ? 'Add payout KYC' : 'Edit payout KYC'} onPress={() => router.push(`/partner/societies/payout?id=${societyId}`)} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID="partner-society-payout-edit" /> : null}
      <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
        The platform owner creates the Cashfree account from these details. When it turns active, online collection switches to it automatically.
      </T>
    </PCard>
  );
}

/** Online payment settings (PATCH /platform/societies/:id/payments); read-only without societies.manage. */
function PaymentsConfig({ society, onSaved, readOnly }) {
  // Re-mounted (key) when the saved settings change, so the form always starts from the server's values.
  const [v, setV] = useState(() => ({ onlineEnabled: Boolean(society.payments?.onlineEnabled), settlementMode: society.payments?.settlementMode || 'none', linkedAccountId: society.payments?.linkedAccountId || '' }));
  const [error, setError] = useState(null);
  const [save, busy] = usePartnerAction(() => api(`/platform/societies/${society._id}/payments`, { method: 'PATCH', body: { onlineEnabled: v.onlineEnabled, settlementMode: v.settlementMode, linkedAccountId: v.linkedAccountId.trim() || undefined } }), { success: 'Online payment settings saved', onDone: onSaved });
  const change = (patch) => (setV((x) => ({ ...x, ...patch })), setError(null));
  const submit = () => {
    const acc = v.linkedAccountId.trim();
    if (v.onlineEnabled && v.settlementMode === 'none') return setError('Choose a verified settlement mode before enabling online collection');
    if (v.settlementMode === 'razorpay_route' && !/^acc_[A-Za-z0-9]+$/.test(acc)) return setError('Razorpay Route needs the society’s linked account id (acc_…)');
    if (v.settlementMode === 'cashfree_split' && !/^[A-Za-z0-9_]{3,50}$/.test(acc)) return setError('Cashfree Easy Split needs the society’s Cashfree vendor id: 3–50 letters, digits or _ (e.g. society_greenpark)');
    setError(null);
    save();
  };
  const p = society.payments || {};
  return (
    <PCard testID="partner-society-payments">
      <T weight="bold" size={14} color={colors.navy}>
        Online payments
      </T>
      <T size={12} color={colors.muted} style={{ lineHeight: 18 }}>
        Residents can pay maintenance online only when (1) the server has payment-gateway keys configured, and (2) a platform admin has verified where this society’s money settles and enabled it here. Until then residents see “online payment unavailable” and the society records payments offline.
      </T>
      {readOnly ? (
        <>
          <KeyValue label="Online collection" value={p.onlineEnabled ? 'Enabled' : 'Off'} />
          <KeyValue label="Settlement mode" value={modeLabel(p.settlementMode)} />
          {p.linkedAccountId && ['razorpay_route', 'cashfree_split'].includes(p.settlementMode) ? <KeyValue label={p.settlementMode === 'cashfree_split' ? 'Cashfree vendor id' : 'Linked account id'} value={p.linkedAccountId} /> : null}
          {SETTLEMENT_HELP[p.settlementMode] ? (
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              {SETTLEMENT_HELP[p.settlementMode]}
            </T>
          ) : null}
        </>
      ) : (
        <>
          <ToggleRow label="Enable online collection" value={v.onlineEnabled} onChange={(x) => change({ onlineEnabled: x })} />
          <T size={11.5} color={colors.muted}>
            Turn on only after verifying the society’s bank or payment-gateway account.
          </T>
          <T weight="bold" size={12.5} color="#1e293b">
            Settlement mode
          </T>
          <View style={{ gap: 6 }} accessibilityRole="radiogroup">
            {SETTLEMENT_MODES.map(([k, label]) => {
              const on = v.settlementMode === k;
              return (
                <Pressable key={k} onPress={() => change({ settlementMode: k })} accessibilityRole="radio" accessibilityState={{ checked: on }} style={({ pressed }) => [styles.radio, on && styles.radioOn, pressed && { opacity: 0.85 }]} testID={`partner-society-mode-${k}`}>
                  <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.navy : colors.subtle} />
                  <T size={13} weight={on ? 'bold' : 'semibold'} color={colors.text} style={{ flex: 1 }}>
                    {label}
                  </T>
                </Pressable>
              );
            })}
          </View>
          {v.settlementMode === 'razorpay_route' ? <Field label="Linked account id" value={v.linkedAccountId} onChangeText={(x) => change({ linkedAccountId: x })} placeholder="acc_XXXXXXXXXXXX" autoCapitalize="none" autoCorrect={false} maxLength={60} /> : null}
          {v.settlementMode === 'cashfree_split' ? <Field label="Society’s Cashfree vendor id" hint="From Cashfree → Easy Split → Vendors. 3–50 letters, digits or _." value={v.linkedAccountId} onChangeText={(x) => change({ linkedAccountId: x })} placeholder="society_greenpark" autoCapitalize="none" autoCorrect={false} maxLength={50} testID="partner-society-cashfree-id" /> : null}
          {SETTLEMENT_HELP[v.settlementMode] ? (
            <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
              {SETTLEMENT_HELP[v.settlementMode]}
            </T>
          ) : null}
          {error ? (
            <Hint tone="coral" icon="alert-circle-outline">
              {error}
            </Hint>
          ) : null}
        </>
      )}
      {p.verifiedAt ? (
        <T size={11.5} color={colors.muted}>
          {`Last changed ${timeAgo(p.verifiedAt)}`}
        </T>
      ) : null}
      {!readOnly ? <Button title="Save payment settings" icon="save-outline" variant="brand" small style={{ minHeight: 44 }} loading={busy} onPress={submit} testID="partner-society-payments-save" /> : null}
    </PCard>
  );
}

/** ₹50 joining bonus switch (PATCH /platform/societies/:id/joining-bonus). */
function JoiningBonusConfig({ society, onSaved, readOnly }) {
  const on = society.settings?.joiningBonus !== false;
  const [save, busy] = usePartnerAction((enabled) => api(`/platform/societies/${society._id}/joining-bonus`, { method: 'PATCH', body: { enabled } }), { success: 'Joining bonus setting saved', onDone: onSaved });
  return (
    <PCard testID="partner-society-joining-bonus">
      <T weight="bold" size={14} color={colors.navy}>
        New member wallet bonus
      </T>
      {readOnly ? <KeyValue label="Give new members ₹50 in their wallet" value={on ? 'On' : 'Off'} /> : <ToggleRow label="Give new members ₹50 in their wallet" value={on} onChange={(x) => !busy && save(x)} />}
      <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
        Credited once per account when this society approves a new member. Members can use it on shop products and services (not dues or facility bookings). NIVASA pays it; vendors still earn in full.
      </T>
      <T size={11.5} color={colors.muted}>
        Turning it off stops new bonuses only. Money already in members’ wallets stays.
      </T>
    </PCard>
  );
}

/** Bottom sheet with a scrollable body and a button row. */
function Sheet({ title, message, onClose, children, footer, testID }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]} accessibilityViewIsModal testID={testID}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }} style={{ flexGrow: 0 }}>
            <T weight="extrabold" size={16} color={colors.navy}>
              {title}
            </T>
            {message ? (
              <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
                {message}
              </T>
            ) : null}
            {children}
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: 10 }}>{footer}</View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Add society admin / staff (POST /platform/societies/:id/admins) — same fields and checks as Master Admin. */
function AddAdminSheet({ societyId, onClose, onDone }) {
  const [v, setV] = useState({ name: '', email: '', phone: '', role: 'admin' });
  const [errors, setErrors] = useState({});
  const email = v.email.trim().toLowerCase();
  const [save, busy] = usePartnerAction(() => api(`/platform/societies/${societyId}/admins`, { method: 'POST', body: { name: v.name.trim(), email, phone: v.phone ? normalizePhone(v.phone) : undefined, role: v.role } }), { success: 'Staff member added', onDone: (r) => r && onDone(r, email) });
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors((e) => ({ ...e, [k]: undefined })));
  const submit = () => {
    const errs = {};
    const name = v.name.trim();
    if (!name) errs.name = 'Enter the name';
    else if (name.length < 2) errs.name = 'Must be at least 2 characters';
    if (!email) errs.email = 'Enter the email';
    else if (!isValidEmail(email)) errs.email = 'Enter a valid email address';
    if (v.phone && !isValidPhone(v.phone)) errs.phone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
    setErrors(errs);
    if (!Object.keys(errs).length) save();
  };
  return (
    <Sheet
      title="Add society admin / staff"
      onClose={busy ? () => {} : onClose}
      testID="partner-society-admin-sheet"
      footer={[
        <Button key="c" title="Cancel" variant="alt" onPress={onClose} disabled={busy} style={{ flex: 1 }} />,
        <Button key="s" title="Add" variant="brand" onPress={submit} loading={busy} style={{ flex: 1.3 }} testID="partner-society-admin-submit" />,
      ]}
    >
      <Field label="Full name *" value={v.name} onChangeText={set('name')} error={errors.name} maxLength={120} autoCapitalize="words" testID="partner-society-admin-name" />
      <Field label="Email *" value={v.email} onChangeText={set('email')} error={errors.email} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} testID="partner-society-admin-email" />
      <Field label="Mobile" prefix="+91" value={v.phone} onChangeText={(x) => set('phone')(phoneInput(x))} error={errors.phone} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} testID="partner-society-admin-phone" />
      <T weight="bold" size={12.5} color="#1e293b">
        Role
      </T>
      <Chips options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))} value={v.role} onChange={set('role')} />
      <View style={styles.roleNote}>
        <T size={11.5} color={colors.hintText}>
          {ROLE_DESCRIPTIONS[v.role]}
        </T>
      </View>
    </Sheet>
  );
}

/** One-time setup link (new admin or reset link), shown once — same wording as Master Admin's SetupLinkModal. */
function SetupLinkSheet({ email, link, emailed, hours = 72, onClose }) {
  return (
    <Sheet title="Share the setup link" onClose={onClose} testID="partner-setup-link" footer={<Button title="Done" variant="brand" onPress={onClose} style={{ flex: 1 }} />}>
      {emailed ? (
        <Hint tone="green" icon="mail-outline">{`Invitation emailed — we emailed ${email} a link to set their password. You can also share the link below.`}</Hint>
      ) : (
        <Hint tone="amber" icon="warning-outline">{`Email is not configured — share this link yourself. Send it to ${email || 'the new user'} over a channel you trust (WhatsApp, SMS, in person). It lets them set their password and is shown only now.`}</Hint>
      )}
      {link ? (
        <View style={{ gap: 8 }}>
          <T weight="bold" size={12.5} color="#1e293b">{`One-time setup link (valid about ${hours} hours)`}</T>
          <View style={styles.linkBox}>
            <T size={12} color={colors.text} selectable testID="partner-setup-link-value">
              {link}
            </T>
          </View>
          <ActionRow>
            <Button key="sh" small style={{ minHeight: 44 }} variant="outline" icon="share-outline" title="Share link" onPress={() => Share.share({ message: link }).catch(() => {})} />
          </ActionRow>
        </View>
      ) : (
        <Hint>This person already has an active account, so no setup link is needed. They can sign in with their existing password.</Hint>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  logo: { width: 56, height: 56, borderRadius: 12, backgroundColor: colors.inputBg, borderWidth: 1, borderColor: colors.border },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metric: { flexBasis: '46%', flexGrow: 1, minWidth: 0, backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4 },
  staffRow: { borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: 10, gap: 8 },
  radio: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.inputBorder, backgroundColor: colors.white },
  radioOn: { borderColor: colors.navy, backgroundColor: colors.goldLight },
  roleNote: { backgroundColor: colors.hint, borderRadius: 10, padding: 10 },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12, maxHeight: '92%' },
  linkBox: { backgroundColor: colors.inputBg, borderWidth: 1, borderColor: colors.inputBorder, borderRadius: 12, padding: 12 },
});
