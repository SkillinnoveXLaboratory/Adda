import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, ErrorState, Field, Hint, LoadingList, PillToggle, SectionTitle, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen } from '../../../../components/PartnerKit';
import { LineOfBusinessPicker } from '../../../../components/LineOfBusinessPicker';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction, useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { NO_ACCESS } from '../../../../lib/partner';
import { serverErrors } from '../../../../lib/partnerVendors';
import { SOCIETY_KYC_DOCS, societyKycErrors, societyKycForm, societyKycPayload } from '../../../../lib/societyPayout';
import { formatAadhaar, phoneInput, PHONE_INPUT_MAX } from '../../../../lib/validation';
import { colors } from '../../../../theme';
import { KycDocPicker } from '../vendors/kyc';

const DOC_HINTS = { panPhoto: 'The society’s PAN card, all text readable', aadhaarFront: 'Secretary / treasurer — side with the number', aadhaarBack: 'Side with the address' };

/**
 * Partner → Societies → society → Payout KYC (`?id=`): the society's PAN, signatory Aadhaar, bank account and business
 * details for its own Cashfree Easy Split account (PUT /platform/societies/:id/payout-kyc, societies.manage).
 * Member payments then settle straight to the society's bank; NIVASA keeps no commission. The platform owner creates
 * the Cashfree account. Typed PAN / Aadhaar / account numbers live only in this screen's state.
 */
export default function PartnerSocietyPayout() {
  const { id } = useLocalSearchParams();
  const { canManage, refreshProfile } = useAuth();
  const manage = canManage('societies');
  const toast = useToast();
  const q = useApi(id && manage ? `/platform/societies/${id}/payout-kyc` : null, { refetchOnFocus: false });
  const d = q.data;
  const [f, setF] = useState(null);
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [uploading, setUploading] = useState(0);
  const form = f || (d ? societyKycForm(d.kyc, d.society) : null);
  const saved = d?.kyc || {};
  const set = (key) => (val) => {
    setF((x) => ({ ...(x || form), [key]: val }));
    setErrors((e) => (e[key] || e.documents ? { ...e, [key]: undefined, documents: undefined } : e));
  };
  const onBusy = (b) => setUploading((n) => Math.max(0, n + (b ? 1 : -1)));
  const [save, saving] = useAction(async () => {
    if (!form || uploading) return;
    setGeneral(null);
    const errs = societyKycErrors(form, saved);
    setErrors(errs);
    const n = Object.keys(errs).length;
    if (n) return toast.error(`${n === 1 ? '1 field needs' : `${n} fields need`} attention`);
    try {
      await api(`/platform/societies/${id}/payout-kyc`, { method: 'PUT', body: societyKycPayload(form) });
      setF(null);
      toast.success('Society payout KYC saved');
      if (router.canGoBack()) router.back();
      else router.replace(`/partner/societies/${id}`);
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED') {
        refreshProfile().catch(() => {});
        return toast.error(NO_ACCESS);
      }
      const { fields, general: msg } = serverErrors(err);
      setErrors(fields);
      setGeneral(msg);
      toast.error(msg || 'Please fix the highlighted fields');
    }
  });
  const upper = (key, n) => (v) => set(key)(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, n));
  const acct = (key) => (v) => set(key)(v.replace(/\D/g, '').slice(0, 18));
  return (
    <PartnerScreen
      area="societies"
      title={saved.status && saved.status !== 'not_submitted' ? 'Edit payout KYC' : 'Add payout KYC'}
      fallback={id ? `/partner/societies/${id}` : '/partner/societies'}
      footer={manage && form ? <Button title={uploading ? 'Wait for the upload…' : 'Save KYC'} icon="shield-checkmark-outline" variant="brand" loading={saving} disabled={uploading > 0} onPress={save} testID="partner-society-kyc-save" /> : null}
    >
      {!manage ? <NoAccess message="Entering a society’s payout KYC needs “manage” on Societies. Ask the platform owner if you need it." /> : null}
      {manage && q.loading && !d ? <LoadingList rows={4} card={90} /> : null}
      {manage && q.error && !d ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {manage && form ? (
        <View style={{ gap: 14 }} testID="partner-society-kyc">
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            {`For ${d.society?.name || 'this society'}. Member maintenance and facility payments go straight to this bank account — NIVASA keeps no commission. Saved encrypted.`}
          </T>
          {general ? <Hint tone="coral" icon="close-circle-outline">{`Not saved: ${general}`}</Hint> : null}
          {saved.pan ? <Hint icon="lock-closed-outline">The saved PAN, Aadhaar and account number aren’t shown. Leave them empty to keep them, or type new ones to change.</Hint> : null}

          <SectionTitle title="Society" />
          <PillToggle
            options={[
              { value: 'business', label: 'Registered society' },
              { value: 'individual', label: 'Individual' },
            ]}
            value={form.accountType}
            onChange={set('accountType')}
          />
          <Field label="Registered name" hint="As on the society’s PAN card" value={form.legalName} onChangeText={set('legalName')} maxLength={120} error={errors.legalName} testID="partner-society-kyc-legalName" />
          <LineOfBusinessPicker value={form.lineOfBusiness} onChange={set('lineOfBusiness')} error={errors.lineOfBusiness} />
          <Field label="Society PAN" hint={saved.pan ? `Saved ${saved.pan} — leave empty to keep` : '5 letters, 4 digits, 1 letter'} value={form.pan} onChangeText={upper('pan', 10)} autoCapitalize="characters" autoCorrect={false} maxLength={10} placeholder="AAACS1234R" error={errors.pan} testID="partner-society-kyc-pan" />
          <Field label="GSTIN (optional)" hint="Must belong to the society’s PAN" value={form.gstin} onChangeText={upper('gstin', 15)} autoCapitalize="characters" autoCorrect={false} maxLength={15} placeholder="27AAACS1234R1Z5" error={errors.gstin} testID="partner-society-kyc-gstin" />
          <Field label="Aadhaar of the authorised signatory" hint={saved.aadhaar ? `Saved ${saved.aadhaar} — leave empty to keep` : 'Stays with NIVASA, not sent to Cashfree'} value={form.aadhaar} onChangeText={(v) => set('aadhaar')(formatAadhaar(v))} keyboardType="number-pad" maxLength={14} placeholder="1234 5678 9012" error={errors.aadhaar} testID="partner-society-kyc-aadhaar" />
          <Field label="City (optional)" value={form.city} onChangeText={set('city')} maxLength={80} error={errors.city} testID="partner-society-kyc-city" />
          <Field label="Registered address (optional)" value={form.address} onChangeText={set('address')} maxLength={300} multiline error={errors.address} testID="partner-society-kyc-address" />

          <SectionTitle title="Society bank account" />
          <Field label="Account holder name" hint="Exactly as the bank has it — Cashfree checks it" value={form.bankAccountHolder} onChangeText={set('bankAccountHolder')} maxLength={120} error={errors.bankAccountHolder} testID="partner-society-kyc-holder" />
          <Field label="Account number" hint={saved.bankAccount ? `Saved ${saved.bankAccount} — leave empty to keep` : '9 to 18 digits'} value={form.bankAccountNumber} onChangeText={acct('bankAccountNumber')} keyboardType="number-pad" maxLength={18} error={errors.bankAccountNumber} testID="partner-society-kyc-account" />
          {form.bankAccountNumber ? <Field label="Confirm account number" value={form.bankAccountConfirm} onChangeText={acct('bankAccountConfirm')} keyboardType="number-pad" maxLength={18} placeholder="Type it again" error={errors.bankAccountConfirm} testID="partner-society-kyc-account-confirm" /> : null}
          <Field label="IFSC" hint="11 characters, 5th is 0" value={form.bankIfsc} onChangeText={upper('bankIfsc', 11)} autoCapitalize="characters" autoCorrect={false} maxLength={11} placeholder="HDFC0001234" error={errors.bankIfsc} testID="partner-society-kyc-ifsc" />
          <Field label="Bank name (optional)" value={form.bankName} onChangeText={set('bankName')} maxLength={120} error={errors.bankName} testID="partner-society-kyc-bank" />

          <SectionTitle title="Contact for Cashfree" />
          <Field label="Contact person" hint="Secretary / treasurer" value={form.contactName} onChangeText={set('contactName')} maxLength={120} error={errors.contactName} testID="partner-society-kyc-contactName" />
          <Field label="Mobile" prefix="+91" value={form.contactPhone} onChangeText={(v) => set('contactPhone')(phoneInput(v))} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} error={errors.contactPhone} testID="partner-society-kyc-contactPhone" />
          <Field label="Email" value={form.contactEmail} onChangeText={set('contactEmail')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} error={errors.contactEmail} testID="partner-society-kyc-contactEmail" />

          <SectionTitle title="Documents" />
          {SOCIETY_KYC_DOCS.map(([k, label]) => (
            <KycDocPicker key={k} label={label} hint={DOC_HINTS[k]} value={form[k]} onChange={set(k)} error={errors[k]} onBusy={onBusy} purpose="society_kyc" endpoint="/platform/societies/uploads" testID={`partner-society-kyc-doc-${k}`} />
          ))}
          {errors.documents ? (
            <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
              {errors.documents}
            </T>
          ) : null}
          <Hint icon="lock-closed-outline">Only the PAN card goes to Cashfree; Aadhaar stays with NIVASA. The platform owner creates the Cashfree account — once Cashfree marks it active, members’ online payments go to this account.</Hint>
        </View>
      ) : null}
    </PartnerScreen>
  );
}
