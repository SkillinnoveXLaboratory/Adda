import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Button, Field, Hint, T, ToggleRow } from '../../../../components/ui';
import { NoAccess, PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { LocationPicker } from '../../../../components/LocationPicker';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { notify } from '../../../../lib/dialog';
import { NO_ACCESS } from '../../../../lib/partner';
import { PHONE_INPUT_MAX, phoneInput } from '../../../../lib/validation';
import { emptyKyc, emptyVendor, KYC_DOC_FIELDS, serverErrors, vendorPayload } from '../../../../lib/partnerVendors';
import { colors } from '../../../../theme';
import { KycDocPicker, KycFormFields } from './kyc';

/** Numbered section card. */
function Section({ step, title, subtitle, children }) {
  return (
    <PCard>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: colors.goldLight, alignItems: 'center', justifyContent: 'center' }}>
          <T weight="extrabold" size={11} color={colors.goldText}>
            {step}
          </T>
        </View>
        <T weight="bold" size={14} color={colors.navy} style={{ flex: 1 }}>
          {title}
        </T>
      </View>
      {subtitle ? (
        <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
          {subtitle}
        </T>
      ) : null}
      <View style={{ gap: 14, marginTop: 4 }}>{children}</View>
    </PCard>
  );
}

/**
 * Partner → Vendors → Add vendor (Master Admin VendorNew, vendors.manage): POST /platform/vendors with account, shop
 * and, optionally, KYC typed on the vendor's behalf (skills/admin-vendor-onboarding). Partners never send rates and
 * never approve KYC (owner only): the vendor starts at 0% commission and the KYC waits for the owner's review.
 */
export default function PartnerVendorNew() {
  const { canManage, refreshProfile } = useAuth();
  const manage = canManage('vendors');
  const toast = useToast();
  const [v, setV] = useState(emptyVendor);
  const [kycOn, setKycOn] = useState(false);
  const [kyc, setKyc] = useState(emptyKyc);
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [uploading, setUploading] = useState(0);

  const clear = (keys) => setErrors((e) => (keys.some((k) => e[k]) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) : e));
  const set = (k) => (val) => (setV((x) => ({ ...x, [k]: val })), clear([k]));
  const setK = (k, val) => (setKyc((x) => ({ ...x, [k]: val })), clear([k, ...(KYC_DOC_FIELDS.some(([d]) => d === k) ? ['documents'] : [])]));
  const onBusy = (b) => setUploading((n) => Math.max(0, n + (b ? 1 : -1)));
  const toggleKyc = (on) => {
    setKycOn(on);
    if (!on) setKyc(emptyKyc()); // don't keep typed PAN / Aadhaar / account around once the section is closed
  };

  const [submit, busy] = useAction(async () => {
    if (uploading) return;
    setGeneral(null);
    const { errors: errs, body } = vendorPayload(v, kycOn ? kyc : null);
    setErrors(errs);
    if (!body) return toast.error(`${Object.keys(errs).length === 1 ? '1 field needs' : `${Object.keys(errs).length} fields need`} attention`);
    try {
      const r = await api('/platform/vendors', { method: 'POST', body });
      setKyc(emptyKyc());
      toast.success(`${r.name} added as a vendor${body.kyc ? ' · KYC waiting for the owner’s review' : ''}`);
      if (r.passwordLoginEnabled === false) notify('App password sign-in is off on the server', 'The account was created, but password sign-in in the app is turned off on this server, so the vendor can’t sign in with this password until the server administrator turns it on.');
      router.replace(`/partner/vendors/${r._id}`);
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED' || err?.code === 'OWNER_ONLY') {
        refreshProfile().catch(() => {});
        return toast.error(err.code === 'OWNER_ONLY' ? 'Only the platform owner can do this.' : NO_ACCESS);
      }
      const { fields, general: msg } = serverErrors(err);
      setErrors(fields);
      setGeneral(msg);
      toast.error(msg || 'Please fix the highlighted fields');
    }
  });

  const errorCount = Object.values(errors).filter(Boolean).length;
  return (
    <PartnerScreen
      area="vendors"
      title="Add vendor"
      fallback="/partner/vendors"
      footer={
        manage ? (
          <View style={{ gap: 6 }}>
            {errorCount ? (
              <T size={11.5} weight="semibold" color={colors.danger} accessibilityLiveRegion="polite">
                {errorCount === 1 ? '1 field needs attention' : `${errorCount} fields need attention`}
              </T>
            ) : null}
            <Button title={uploading ? 'Wait for the upload…' : 'Add vendor'} icon="person-add-outline" variant="brand" loading={busy} disabled={uploading > 0} onPress={submit} testID="partner-vendors-create" />
          </View>
        ) : null
      }
    >
      {!manage ? (
        <NoAccess message="Adding vendors needs “manage” on Vendors. Ask the platform owner if you need it." />
      ) : (
        <View style={{ gap: 14 }} testID="partner-vendors-new">
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            Create a vendor account for someone who can’t sign up themselves. Every vendor you add is recorded with your name.
          </T>
          {general ? (
            <Hint tone="coral" icon="close-circle-outline">
              {`The vendor was not added: ${general}`}
            </Hint>
          ) : null}

          <Section step="1" title="Account" subtitle="The vendor signs in to the NIVASA app with this email and password, choosing “Vendor”. Share the password with them privately.">
            <Field label="Full name" value={v.name} onChangeText={set('name')} maxLength={120} autoComplete="off" placeholder="e.g. Priya Sen" error={errors.name} testID="partner-vendors-name" />
            <Field label="Mobile number" prefix="+91" value={v.phone} onChangeText={(x) => set('phone')(phoneInput(x))} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} autoComplete="off" placeholder="98765 43210" hint="10 digits, starts with 6, 7, 8 or 9" error={errors.phone} testID="partner-vendors-phone" />
            <Field label="Email" value={v.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} autoComplete="off" placeholder="name@example.com" hint="Needed for Cashfree payouts" error={errors.email} testID="partner-vendors-email" />
            <Field label="Password" value={v.password} onChangeText={set('password')} secure autoCapitalize="none" autoCorrect={false} autoComplete="off" maxLength={200} hint="At least 10 characters, with letters and numbers" error={errors.password} testID="partner-vendors-password" />
            <Field label="Confirm password" value={v.confirm} onChangeText={set('confirm')} secure autoCapitalize="none" autoCorrect={false} autoComplete="off" maxLength={200} error={errors.confirm} testID="partner-vendors-confirm" />
          </Section>

          <Section step="2" title="Shop" subtitle="Optional — the vendor can change all of this later in the app (Shop settings).">
            <Field label="Shop name" value={v.shopName} onChangeText={set('shopName')} maxLength={80} placeholder="e.g. Sen Electricals" hint="Shown to members with the vendor’s services and products" error={errors.shopName} testID="partner-vendors-shop-name" />
            <KycDocPicker label="Shop logo (optional)" hint="Square image works best" purpose="vendor_logo" allowPdf={false} value={v.logo} onChange={set('logo')} error={errors.logo} onBusy={onBusy} testID="partner-vendors-logo" />
            {v.logo ? <Button title="Remove logo" variant="ghost" small onPress={() => set('logo')(null)} style={{ alignSelf: 'flex-start', minHeight: 44 }} /> : null}
            <LocationPicker label="Shop location (optional)" hint="Used for members’ “near me” search." value={v.location} onChange={set('location')} testID="partner-vendors-location" />
            {errors.location ? (
              <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
                {errors.location}
              </T>
            ) : null}
          </Section>

          <Hint icon="lock-closed-outline">The vendor starts at 0% commission. The platform owner sets NIVASA’s commission and member discount, approves the KYC and creates the Cashfree payout account. Your share of NIVASA’s earnings from this vendor appears in My earnings once the owner sets it.</Hint>

          <Section step="3" title="KYC & Cashfree payout details" subtitle="Optional. Without KYC the vendor can sign in but can’t list services or products until they submit it in the app (or you add it later from the vendor page).">
            <ToggleRow label="Add KYC now" value={kycOn} onChange={toggleKyc} />
            {kycOn ? <KycFormFields value={kyc} onChange={setK} errors={errors} onBusy={onBusy} /> : null}
          </Section>
        </View>
      )}
    </PartnerScreen>
  );
}
