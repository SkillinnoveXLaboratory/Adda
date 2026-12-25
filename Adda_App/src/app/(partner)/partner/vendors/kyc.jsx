import { useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Button, ErrorState, Field, Hint, LoadingList, PillToggle, SectionTitle, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen } from '../../../../components/PartnerKit';
import { LineOfBusinessPicker } from '../../../../components/LineOfBusinessPicker';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction, useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { notify } from '../../../../lib/dialog';
import { NO_ACCESS } from '../../../../lib/partner';
import { formatAadhaar } from '../../../../lib/validation';
import { KYC_DOC_FIELDS, kycErrors, kycFromProfile, kycPayload, serverErrors, uploadVendorFile, UPLOAD_MAX_MB } from '../../../../lib/partnerVendors';
import { colors } from '../../../../theme';

const DOC_HINTS = { panPhoto: 'Front of the PAN card, all text readable', aadhaarFront: 'Side with the photo and Aadhaar number', aadhaarBack: 'Side with the address' };

/**
 * One KYC document: thumbnail (image) or PDF tile, and "Choose" / "Replace" (photo library, camera or PDF). Uploads at
 * once through POST /platform/vendors/uploads (purpose kyc) and reports `{ _id, url, mimeType, sig }`.
 */
export function KycDocPicker({ label, hint, value, onChange, error, onBusy, purpose = 'kyc', endpoint, allowPdf = true, testID }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const upload = async (asset) => {
    setBusy(true);
    onBusy?.(true);
    try {
      onChange(await uploadVendorFile(asset, purpose, endpoint));
    } catch (err) {
      toast.error(err?.message || 'Upload failed');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };
  const library = async () => {
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return notify('Photo access needed', 'Allow photo access in your phone settings to attach the document.');
    }
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
    if (!res.canceled && res.assets?.[0]) await upload(res.assets[0]);
  };
  const camera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return notify('Camera access needed', 'Allow camera access in your phone settings to take a photo.');
    const res = await ImagePicker.launchCameraAsync({ quality: 0.7, exif: false });
    if (!res.canceled && res.assets?.[0]) await upload(res.assets[0]);
  };
  const pdf = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true, multiple: false });
    const a = !res.canceled && res.assets?.[0];
    if (a) await upload({ ...a, fileName: a.name, mimeType: 'application/pdf', fileSize: a.size });
  };
  const choose = () => {
    if (busy) return;
    const options = [{ text: 'Photo library', onPress: library }];
    if (Platform.OS !== 'web') options.push({ text: 'Take a photo', onPress: camera });
    if (allowPdf) options.push({ text: 'PDF document', onPress: pdf });
    if (Platform.OS === 'web' || options.length === 1) return library();
    options.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert(label, `A clear photo${allowPdf ? ' or PDF' : ''}, up to ${UPLOAD_MAX_MB} MB.`, options);
  };
  const isPdf = value?.mimeType === 'application/pdf';
  const src = value ? value.localUri || absoluteUrl(value.url) : null;
  return (
    <View style={{ gap: 6 }} testID={testID}>
      <View style={[s.doc, error && { borderColor: colors.danger }]}>
        <View style={s.thumb}>
          {busy ? <ActivityIndicator color={colors.navy} /> : value && !isPdf && src ? <Image source={{ uri: src }} style={s.thumbImg} accessibilityLabel={label} /> : <Ionicons name={value ? 'document-text-outline' : 'image-outline'} size={26} color={value ? colors.goldDark : colors.subtle} />}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T weight="bold" size={13} color={colors.navy} numberOfLines={2}>
            {label}
          </T>
          <T size={11.5} color={value ? colors.green : colors.muted} numberOfLines={2}>
            {busy ? 'Uploading…' : value ? (value.name || (isPdf ? 'PDF uploaded' : 'Photo uploaded')) : hint || 'Not uploaded'}
          </T>
        </View>
        <Button title={value ? 'Replace' : 'Choose'} variant="alt" small disabled={busy} onPress={choose} style={{ minHeight: 44 }} testID={testID ? `${testID}-choose` : undefined} accessibilityLabel={`${value ? 'Replace' : 'Choose'} ${label}`} />
      </View>
      {error ? (
        <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
          {error}
        </T>
      ) : null}
    </View>
  );
}

/** Checkbox row (≥ 44 px). */
export function CheckRow({ checked, onChange, children, testID }) {
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }} style={s.check} testID={testID}>
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={22} color={checked ? colors.navy : colors.subtle} />
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </Pressable>
  );
}

/**
 * KYC + Cashfree split details typed by a partner on the vendor's behalf (same fields and rules as Master Admin's
 * KycDetailsForm). Controlled: `value` (see emptyKyc), `onChange(key, val)`, `errors` keyed by field, `onBusy(bool)`
 * while a document uploads. Partners can't approve: the KYC always goes to the platform owner's review queue.
 */
export function KycFormFields({ value, onChange, errors = {}, onBusy }) {
  const set = (k) => (v) => onChange(k, v);
  return (
    <View style={{ gap: 14 }} testID="partner-vendors-kyc-form">
      <SectionTitle title="Business" />
      <PillToggle
        options={[
          { value: 'individual', label: 'Individual' },
          { value: 'business', label: 'Business' },
        ]}
        value={value.businessType}
        onChange={set('businessType')}
      />
      <Field label="Business / legal name" hint="As on the PAN card" value={value.businessName} onChangeText={set('businessName')} maxLength={120} placeholder="e.g. Sen Electricals" error={errors.businessName} testID="partner-vendors-kyc-businessName" />
      <LineOfBusinessPicker value={value.lineOfBusiness} onChange={set('lineOfBusiness')} error={errors.lineOfBusiness} />
      <Field label="GSTIN (optional)" hint="Needed above ₹20 lakh a year · must belong to the PAN" value={value.gstin} onChangeText={(v) => onChange('gstin', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15))} autoCapitalize="characters" autoCorrect={false} maxLength={15} placeholder="27ABCDE1234F1Z5" error={errors.gstin} testID="partner-vendors-kyc-gstin" />
      <Field label="City" value={value.city} onChangeText={set('city')} maxLength={80} placeholder="e.g. Kolkata" error={errors.city} testID="partner-vendors-kyc-city" />
      <Field label="Address (optional)" value={value.address} onChangeText={set('address')} maxLength={300} multiline placeholder="Shop / office address" error={errors.address} testID="partner-vendors-kyc-address" />

      <SectionTitle title="Identity" />
      <Field label="PAN" hint="5 letters, 4 digits, 1 letter" value={value.pan} onChangeText={(v) => onChange('pan', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))} autoCapitalize="characters" autoCorrect={false} maxLength={10} placeholder="ABCDE1234F" error={errors.pan} testID="partner-vendors-kyc-pan" />
      <Field label="Aadhaar number" hint="12 digits — checked for typos before saving" value={value.aadhaar} onChangeText={(v) => onChange('aadhaar', formatAadhaar(v))} keyboardType="number-pad" maxLength={14} placeholder="1234 5678 9012" error={errors.aadhaar} testID="partner-vendors-kyc-aadhaar" />

      <SectionTitle title="Bank account for payouts" />
      <Field label="Account holder name" value={value.bankAccountHolder} onChangeText={set('bankAccountHolder')} maxLength={120} placeholder="As printed on the passbook" error={errors.bankAccountHolder} testID="partner-vendors-kyc-holder" />
      <Field label="Account number" hint="9 to 18 digits" value={value.bankAccountNumber} onChangeText={(v) => onChange('bankAccountNumber', v.replace(/\D/g, '').slice(0, 18))} keyboardType="number-pad" maxLength={18} error={errors.bankAccountNumber} testID="partner-vendors-kyc-account" />
      <Field label="Confirm account number" value={value.bankAccountConfirm} onChangeText={(v) => onChange('bankAccountConfirm', v.replace(/\D/g, '').slice(0, 18))} keyboardType="number-pad" maxLength={18} placeholder="Type it again" error={errors.bankAccountConfirm} testID="partner-vendors-kyc-account-confirm" />
      <Field label="IFSC" hint="11 characters, 5th is 0" value={value.bankIfsc} onChangeText={(v) => onChange('bankIfsc', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11))} autoCapitalize="characters" autoCorrect={false} maxLength={11} placeholder="SBIN0001234" error={errors.bankIfsc} testID="partner-vendors-kyc-ifsc" />
      <Field label="Bank name (optional)" value={value.bankName} onChangeText={set('bankName')} maxLength={120} placeholder="e.g. State Bank of India" error={errors.bankName} testID="partner-vendors-kyc-bank" />

      <SectionTitle title="Documents" />
      {KYC_DOC_FIELDS.map(([k, label]) => (
        <KycDocPicker key={k} label={label} hint={DOC_HINTS[k]} value={value[k]} onChange={(v) => onChange(k, v)} error={errors[k]} onBusy={onBusy} testID={`partner-vendors-kyc-doc-${k}`} />
      ))}
      {errors.documents ? (
        <T size={12} color={colors.danger} accessibilityLiveRegion="polite" testID="partner-vendors-kyc-documents-error">
          {errors.documents}
        </T>
      ) : null}
      <T size={11.5} color={colors.muted} style={{ lineHeight: 17 }}>
        Three different, readable files. They stay private: only admins with the vendor permission can open them.
      </T>

      <CheckRow checked={value.vendorConsent} onChange={(v) => onChange('vendorConsent', v)} testID="partner-vendors-kyc-consent">
        <T size={12.5} color={colors.textSoft} style={{ lineHeight: 18 }}>
          <T weight="bold" size={12.5} color={colors.navy}>
            The vendor agreed to KYC verification
          </T>
          {' — they gave these details and agreed that NIVASA verifies them and shares the bank details, PAN (number and card photo), GSTIN and line of business with Cashfree for payouts.'}
        </T>
      </CheckRow>
      {errors.vendorConsent ? (
        <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
          {errors.vendorConsent}
        </T>
      ) : null}
      <Hint icon="lock-closed-outline">The KYC goes to the platform owner for review. Only the owner approves KYC and creates the Cashfree payout account.</Hint>
    </View>
  );
}

/**
 * Partner → Vendors → Enter / edit KYC details for one vendor (`?id=`): PUT /platform/vendors/:id/kyc-details
 * (vendors.manage, always `approve: false`). Typed PAN / Aadhaar / account numbers live only in this screen's state.
 */
export default function PartnerVendorKyc() {
  const { id } = useLocalSearchParams();
  const { canManage, refreshProfile } = useAuth();
  const manage = canManage('vendors');
  const toast = useToast();
  const q = useApi(id && manage ? `/platform/vendors/${id}` : null, { refetchOnFocus: false });
  const d = q.data;
  const status = d?.profile?.kycStatus || 'not_submitted';
  const [k, setK] = useState(null);
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [uploading, setUploading] = useState(0);
  const form = k || (d ? kycFromProfile(d.profile) : null);
  const had = Boolean(d?.profile?.pan || d?.profile?.aadhaar || d?.profile?.bankAccount);
  const onChange = (key, val) => {
    setK((x) => ({ ...(x || form), [key]: val }));
    setErrors((e) => (e[key] || (e.documents && KYC_DOC_FIELDS.some(([f]) => f === key)) ? { ...e, [key]: undefined, documents: KYC_DOC_FIELDS.some(([f]) => f === key) ? undefined : e.documents } : e));
  };
  const onBusy = (b) => setUploading((n) => Math.max(0, n + (b ? 1 : -1)));
  const [save, saving] = useAction(async () => {
    if (!form || uploading) return;
    setGeneral(null);
    const errs = kycErrors(form);
    setErrors(errs);
    if (Object.keys(errs).length) return toast.error(`${Object.keys(errs).length === 1 ? '1 field needs' : `${Object.keys(errs).length} fields need`} attention`);
    try {
      await api(`/platform/vendors/${id}/kyc-details`, { method: 'PUT', body: kycPayload(form) });
      setK(null);
      toast.success('KYC saved — waiting for the owner’s review');
      if (router.canGoBack()) router.back();
      else router.replace(`/partner/vendors/${id}`);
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
  const blocked = d && (status === 'approved' || !d.kycAvailable);
  const title = status === 'not_submitted' ? 'Enter KYC details' : 'Edit KYC details';
  return (
    <PartnerScreen
      area="vendors"
      title={title}
      fallback={id ? `/partner/vendors/${id}` : '/partner/vendors'}
      footer={manage && form && !blocked ? <Button title={uploading ? 'Wait for the upload…' : 'Save KYC'} icon="shield-checkmark-outline" variant="brand" loading={saving} disabled={uploading > 0} onPress={save} testID="partner-vendors-kyc-save" /> : null}
    >
      {!manage ? <NoAccess message="Entering KYC needs “manage” on Vendors. Ask the platform owner if you need it." /> : null}
      {manage && q.loading && !d ? <LoadingList rows={4} card={90} /> : null}
      {manage && q.error && !d ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {manage && d ? (
        <View style={{ gap: 14 }} testID="partner-vendors-kyc">
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            {`For ${d.profile?.businessName || d.user?.name || 'this vendor'}. Typed on the vendor’s behalf; saved encrypted, and your name is recorded as the person who entered it.`}
          </T>
          {!d.kycAvailable ? <Hint tone="coral" icon="alert-circle-outline">Vendor verification isn’t set up on this server (no KYC encryption key), so KYC can’t be saved. Ask the server administrator.</Hint> : null}
          {status === 'approved' ? <Hint tone="amber" icon="shield-checkmark-outline">This vendor’s KYC is approved. Approved KYC can’t be edited — reject it first from the vendor page to change verified details.</Hint> : null}
          {!blocked ? (
            <>
              {general ? (
                <Hint tone="coral" icon="close-circle-outline">
                  {`Not saved: ${general}`}
                </Hint>
              ) : null}
              {had ? <Hint icon="lock-closed-outline">For safety the saved PAN, Aadhaar and account numbers aren’t filled in — type them again. The current document photos are kept unless you replace them.</Hint> : null}
              <KycFormFields value={form} onChange={onChange} errors={errors} onBusy={onBusy} />
            </>
          ) : null}
        </View>
      ) : null}
    </PartnerScreen>
  );
}

const s = StyleSheet.create({
  doc: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.inputBorder, borderRadius: 12, padding: 10, minHeight: 64 },
  thumb: { width: 56, height: 56, borderRadius: 10, backgroundColor: colors.inputBg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  thumbImg: { width: 56, height: 56 },
  check: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 6, minHeight: 44 },
});
