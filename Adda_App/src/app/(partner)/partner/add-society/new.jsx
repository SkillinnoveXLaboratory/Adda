import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import { Button, Field, Hint, PillToggle, T, ToggleRow } from '../../../../components/ui';
import { NoAccess, PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { LocationPicker } from '../../../../components/LocationPicker';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction } from '../../../../hooks/useApi';
import { api, ApiError, tokenSecondsLeft } from '../../../../lib/api';
import { notify } from '../../../../lib/dialog';
import { NO_ACCESS } from '../../../../lib/partner';
import { UPLOAD_MAX_MB } from '../../../../lib/partnerVendors';
import { isValidEmail, isValidPhone, normalizePhone, PHONE_INPUT_MAX, phoneInput } from '../../../../lib/validation';
import { colors } from '../../../../theme';

const MAX_DOCS = 6;
const UPLOAD_TIMEOUT_MS = 90_000;

const EMPTY = {
  societyName: '',
  propertyType: '',
  registrationStatus: '',
  totalUnits: '',
  totalBuildings: '',
  totalFloors: '',
  promoterName: '',
  promoterPhone: '',
  builderName: '',
  builderPhone: '',
  addressLine: '',
  area: '',
  city: '',
  state: '',
  pincode: '',
  location: null,
  phone: '',
  email: '',
  sameAsPromoter: false,
  repName: '',
  repDesignation: '',
  repPhone: '',
  repEmail: '',
  layoutPlan: null,
  photos: [],
  documents: [],
};
/** Society photos: at least one, at most four (images only). */
const MAX_PHOTOS = 4;

const digitsOnly = (v, max = 6) => String(v || '').replace(/\D/g, '').slice(0, max);
const trim = (v) => String(v || '').trim();
/** Same rule as the server's society contact number: a mobile, or a landline with its STD code (10 digits). */
const contactDigits = (v) => String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');

function countError(value, label, max) {
  if (!trim(value)) return `Enter the ${label}`;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return `The ${label} must be at least 1`;
  if (n > max) return `The ${label} can be at most ${max.toLocaleString('en-IN')}`;
  return null;
}
function textError(value, label, min, max) {
  const v = trim(value);
  if (v.length < min) return min > 1 ? (v ? `${label} needs at least ${min} characters` : `Enter the ${label.toLowerCase()}`) : `Enter the ${label.toLowerCase()}`;
  if (v.length > max) return `${label} can be at most ${max} characters`;
  return null;
}
const mobileError = (v, who) => (!trim(v) ? `Enter the ${who} mobile number` : isValidPhone(v) ? null : 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)');

/** Client checks that mirror the server's platformRegistration rules (the server stays the authority) → { errors, body }. */
function buildRequest(f) {
  const e = {};
  const plot = f.propertyType === 'plot';
  const repName = f.sameAsPromoter ? f.promoterName : f.repName;
  const repPhone = f.sameAsPromoter ? f.promoterPhone : f.repPhone;
  e.societyName = textError(f.societyName, 'Society name', 3, 160);
  if (!f.propertyType) e.propertyType = 'Choose Building or Plot';
  if (!f.registrationStatus) e.registrationStatus = 'Choose Registered or Unregistered';
  e.totalUnits = countError(f.totalUnits, plot ? 'number of plots' : f.propertyType ? 'number of flats' : 'number of flats / plots', 100000);
  if (f.propertyType === 'building') {
    e.totalBuildings = countError(f.totalBuildings, 'number of buildings', 1000);
    e.totalFloors = countError(f.totalFloors, 'number of floors', 200);
  }
  e.promoterName = textError(f.promoterName, 'Chief promoter name', 2, 120);
  e.promoterPhone = mobileError(f.promoterPhone, 'chief promoter’s');
  if (trim(f.builderName).length > 160) e.builderName = 'Builder / developer name can be at most 160 characters';
  if (trim(f.builderPhone) && !isValidPhone(f.builderPhone)) e.builderPhone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
  if (trim(f.builderPhone) && !trim(f.builderName)) e.builderName = 'Enter the builder / developer name';
  e.addressLine = textError(f.addressLine, 'Address', 5, 300);
  if (trim(f.area).length > 120) e.area = 'Area can be at most 120 characters';
  e.city = textError(f.city, 'City', 2, 80);
  e.state = textError(f.state, 'State', 2, 80);
  if (!/^\d{6}$/.test(trim(f.pincode))) e.pincode = 'Enter a 6-digit PIN code';
  if (!f.location) e.location = 'Set the society’s location on the map (search, use your location or drag the pin)';
  if (!trim(f.phone)) e.phone = 'Enter the society’s phone number';
  else if (!/^[2-9]\d{9}$/.test(contactDigits(f.phone))) e.phone = 'Enter a 10-digit phone number: a mobile number, or a landline with its STD code (e.g. 033 2234 5678)';
  if (!trim(f.email)) e.email = 'Enter the society’s email address';
  else if (!isValidEmail(f.email) || trim(f.email).length > 200) e.email = 'Enter a valid email address, e.g. office@society.in';
  e.repName = textError(repName, 'Name', 2, 120);
  if (trim(f.repDesignation).length > 80) e.repDesignation = 'Designation can be at most 80 characters';
  e.repPhone = mobileError(repPhone, 'admin’s');
  if (!trim(f.repEmail)) e.repEmail = 'Enter the admin’s email address';
  else if (!isValidEmail(f.repEmail) || trim(f.repEmail).length > 200) e.repEmail = 'Enter a valid email address, e.g. name@example.com';
  if (!f.layoutPlan) e.layoutPlan = 'Upload the sanctioned layout plan';
  if (!f.photos.length) e.photos = 'Add at least one photo of the society';
  else if (f.photos.length > MAX_PHOTOS) e.photos = `Add at most ${MAX_PHOTOS} society photos`;
  if (f.documents.length > MAX_DOCS) e.documents = `Up to ${MAX_DOCS} documents`;
  const errors = Object.fromEntries(Object.entries(e).filter(([, v]) => v));
  if (Object.keys(errors).length) return { errors, body: null };

  const builder = trim(f.builderName) || trim(f.builderPhone) ? { name: trim(f.builderName) || undefined, phone: trim(f.builderPhone) ? normalizePhone(f.builderPhone) : undefined } : undefined;
  const body = {
    societyName: trim(f.societyName),
    addressLine: trim(f.addressLine),
    ...(trim(f.area) ? { area: trim(f.area) } : {}),
    city: trim(f.city),
    state: trim(f.state),
    pincode: trim(f.pincode),
    phone: contactDigits(f.phone),
    email: trim(f.email).toLowerCase(),
    totalUnits: Number(f.totalUnits),
    propertyDetails: {
      propertyType: f.propertyType,
      registrationStatus: f.registrationStatus,
      ...(plot ? {} : { totalBuildings: Number(f.totalBuildings), totalFloors: Number(f.totalFloors) }),
      chiefPromoter: { name: trim(f.promoterName), phone: normalizePhone(f.promoterPhone) },
      ...(builder ? { builder } : {}),
    },
    layoutPlan: f.layoutPlan._id,
    photos: f.photos.map((x) => x._id),
    location: { lat: f.location.lat, lng: f.location.lng, ...(f.location.label ? { label: String(f.location.label).slice(0, 200) } : {}) },
    representative: { name: trim(repName), ...(trim(f.repDesignation) ? { designation: trim(f.repDesignation) } : {}), phone: normalizePhone(repPhone), email: trim(f.repEmail).toLowerCase() },
    documents: f.documents.map((d) => d._id),
  };
  return { errors: {}, body };
}

/** Server field path (e.g. "propertyDetails.chiefPromoter.phone") → form field. */
const PATHS = {
  'propertyDetails.propertyType': 'propertyType',
  'propertyDetails.registrationStatus': 'registrationStatus',
  'propertyDetails.totalBuildings': 'totalBuildings',
  'propertyDetails.totalFloors': 'totalFloors',
  'propertyDetails.chiefPromoter.name': 'promoterName',
  'propertyDetails.chiefPromoter.phone': 'promoterPhone',
  'propertyDetails.builder.name': 'builderName',
  'propertyDetails.builder.phone': 'builderPhone',
  'representative.name': 'repName',
  'representative.designation': 'repDesignation',
  'representative.phone': 'repPhone',
  'representative.email': 'repEmail',
};
const TOP_FIELDS = ['societyName', 'addressLine', 'area', 'city', 'state', 'pincode', 'phone', 'email', 'totalUnits', 'layoutPlan'];
function fieldFor(path, sameAsPromoter) {
  const p = String(path || '');
  let f = PATHS[p];
  if (!f && p.startsWith('location')) f = 'location';
  if (!f && p.startsWith('documents')) f = 'documents';
  if (!f && p.startsWith('photos')) f = 'photos';
  if (!f && p.startsWith('propertyDetails.chiefPromoter')) f = 'promoterName';
  if (!f && TOP_FIELDS.includes(p)) f = p;
  // With "Same as chief promoter" on, the admin's name / mobile come from the promoter fields.
  if (sameAsPromoter && f === 'repName') return 'promoterName';
  if (sameAsPromoter && f === 'repPhone') return 'promoterPhone';
  return f || null;
}
function serverErrors(err, sameAsPromoter) {
  const fields = {};
  if (err?.code === 'VALIDATION_ERROR' && Array.isArray(err.details)) {
    for (const d of err.details) {
      const f = fieldFor(d.path, sameAsPromoter);
      if (f && !fields[f]) fields[f] = d.message;
    }
  } else if (err?.status === 400 && /layout plan/i.test(String(err.message || ''))) fields.layoutPlan = err.message;
  if (Object.keys(fields).length) return { fields, general: null };
  return { fields, general: err?.message || 'Something went wrong. Please try again.' };
}

// ---------- uploads: POST /platform/society-registrations/uploads (onboarding.manage, multipart `file`) ----------
function uploadForm(asset) {
  const form = new FormData();
  const name = asset.fileName || asset.name || `upload-${Date.now()}.${(asset.mimeType || 'image/jpeg').split('/')[1] || 'jpg'}`;
  if (asset.file) form.append('file', asset.file, name);
  else if (Platform.OS === 'web') form.append('file', { uri: asset.uri, name, type: asset.mimeType || 'image/jpeg' });
  else form.append('file', new ExpoFile(asset.uri), name); // expo/fetch can't send RN { uri, name, type } parts (see lib/api.js)
  return form;
}
/** A cheap authenticated call: renews an expired access token through api()'s refresh-and-retry. */
const touchSession = () => api('/me').catch(() => null);
/** Uploads one picked image / PDF; renews the session first and retries once after a dropped connection (like the vendor uploads). */
async function uploadRegistrationFile(asset) {
  const size = asset.fileSize ?? asset.size;
  const label = asset.fileName || asset.name || 'This file';
  if (size && size > UPLOAD_MAX_MB * 1024 * 1024) throw new ApiError(400, 'FILE_TOO_LARGE', `${label} is larger than ${UPLOAD_MAX_MB} MB`);
  if (tokenSecondsLeft() < 60) await touchSession();
  const send = () => api('/platform/society-registrations/uploads', { method: 'POST', body: uploadForm(asset), timeoutMs: UPLOAD_TIMEOUT_MS });
  let media;
  try {
    media = await send();
  } catch (err) {
    if (err?.code !== 'NETWORK') throw err;
    await touchSession();
    try {
      media = await send();
    } catch (retryErr) {
      if (retryErr?.code === 'NETWORK') throw new ApiError(0, 'NETWORK', 'The file could not be uploaded. Check your connection (Wi-Fi works best for large files) and try again.');
      throw retryErr;
    }
  }
  return { _id: media._id, mimeType: media.mimeType || asset.mimeType, size: media.size, name: media.originalName || asset.fileName || asset.name || null, localUri: asset.uri || null };
}

/** Opens the photo library / camera / PDF picker and resolves with the picked asset (or null). */
function pickFile(title, { imagesOnly = false } = {}) {
  const library = async () => {
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        notify('Photo access needed', 'Allow photo access in your phone settings to attach the file.');
        return null;
      }
    }
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8, exif: false });
    return !res.canceled && res.assets?.[0] ? res.assets[0] : null;
  };
  const camera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      notify('Camera access needed', 'Allow camera access in your phone settings to take a photo.');
      return null;
    }
    const res = await ImagePicker.launchCameraAsync({ quality: 0.8, exif: false });
    return !res.canceled && res.assets?.[0] ? res.assets[0] : null;
  };
  const document = async (types) => {
    const res = await DocumentPicker.getDocumentAsync({ type: types, copyToCacheDirectory: true, multiple: false });
    const a = !res.canceled && res.assets?.[0];
    return a ? { ...a, fileName: a.name, mimeType: a.mimeType || (/\.pdf$/i.test(a.name || '') ? 'application/pdf' : undefined), fileSize: a.size } : null;
  };
  // The web build has no action sheet: one file chooser for images and PDFs.
  if (Platform.OS === 'web') return document(['image/jpeg', 'image/png', 'image/webp', ...(imagesOnly ? [] : ['application/pdf'])]);
  return new Promise((resolve) => {
    const run = (fn) => () => fn().then(resolve, () => resolve(null));
    Alert.alert(title, `A clear photo${imagesOnly ? '' : ' or a PDF'}, up to ${UPLOAD_MAX_MB} MB.`, [
      { text: 'Photo library', onPress: run(library) },
      { text: 'Take a photo', onPress: run(camera) },
      ...(imagesOnly ? [] : [{ text: 'PDF document', onPress: run(() => document('application/pdf')) }]),
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

/** Numbered section card. */
function Section({ step, title, subtitle, children, testID }) {
  return (
    <PCard testID={testID}>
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

/** Label + choice pills + error (for Building / Plot and Registered / Unregistered). */
function Choice({ label, options, value, onChange, error, testID }) {
  return (
    <View style={{ gap: 7 }} testID={testID}>
      <T weight="bold" size={12.5} color={colors.textSoft}>
        {label}
      </T>
      <PillToggle options={options} value={value} onChange={onChange} />
      {error ? (
        <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
          {error}
        </T>
      ) : null}
    </View>
  );
}

/** Error line under a non-Field control. */
function FieldError({ children }) {
  return children ? (
    <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
      {children}
    </T>
  ) : null;
}

/** One uploaded file row: icon, name, and the given actions. */
function FileRow({ file, busy, label, children, error, testID }) {
  const isPdf = file?.mimeType === 'application/pdf';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: error ? colors.danger : colors.border, borderRadius: 12, padding: 10, flexWrap: 'wrap' }} testID={testID}>
      <View style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        {busy ? <ActivityIndicator color={colors.navy} /> : <Ionicons name={file ? (isPdf ? 'document-text-outline' : 'image-outline') : 'cloud-upload-outline'} size={22} color={file ? colors.goldDark : colors.subtle} />}
      </View>
      <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
        <T weight="bold" size={13} color={colors.navy} numberOfLines={2}>
          {label}
        </T>
        <T size={11.5} color={file ? colors.green : colors.muted} numberOfLines={2}>
          {busy ? 'Uploading…' : file ? file.name || (isPdf ? 'PDF uploaded' : 'Photo uploaded') : `Photo or PDF, up to ${UPLOAD_MAX_MB} MB`}
        </T>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>{children}</View>
    </View>
  );
}

/**
 * Partner → Add society → form (onboarding.manage): POST /platform/society-registrations. The society is never created
 * here — the application always waits for approval by the platform owner or another partner.
 */
export default function PartnerAddSocietyNew() {
  const { canManage, refreshProfile } = useAuth();
  const manage = canManage('onboarding');
  const toast = useToast();
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const done = useRef(false);
  const uploading = planBusy || docBusy || photoBusy;
  const plot = f.propertyType === 'plot';

  const clear = (keys) => setErrors((e) => (keys.some((k) => e[k]) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) : e));
  const set = (k, also = []) => (val) => (setF((x) => ({ ...x, [k]: val })), clear([k, ...also]));
  // With "Same as chief promoter", editing the promoter also clears the admin's name / mobile errors.
  const setPromoter = (k, rep) => (val) => (setF((x) => ({ ...x, [k]: val })), clear([k, ...(f.sameAsPromoter ? [rep] : [])]));

  const uploadPicked = async (title, setBusy, opts) => {
    const asset = await pickFile(title, opts);
    if (!asset) return null;
    setBusy(true);
    try {
      return await uploadRegistrationFile(asset);
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED') {
        refreshProfile().catch(() => {});
        toast.error(NO_ACCESS);
      } else toast.error(err?.message || 'Upload failed');
      return null;
    } finally {
      setBusy(false);
    }
  };
  const chooseLayoutPlan = async () => {
    if (uploading) return;
    const media = await uploadPicked('Sanctioned layout plan', setPlanBusy);
    if (media) set('layoutPlan')(media);
  };
  const addPhoto = async () => {
    if (uploading || f.photos.length >= MAX_PHOTOS) return;
    const media = await uploadPicked('Add a society photo', setPhotoBusy, { imagesOnly: true });
    if (!media) return;
    if (media.mimeType && !/^image\//.test(media.mimeType)) return toast.error('Choose a photo (JPG, PNG or WebP), not a PDF');
    setF((x) => (x.photos.length >= MAX_PHOTOS ? x : { ...x, photos: [...x.photos, media] }));
    clear(['photos']);
  };
  const addDocument = async () => {
    if (uploading || f.documents.length >= MAX_DOCS) return;
    const media = await uploadPicked('Add a document', setDocBusy);
    if (media) {
      setF((x) => (x.documents.length >= MAX_DOCS ? x : { ...x, documents: [...x.documents, media] }));
      clear(['documents']);
    }
  };

  const [submit, busy] = useAction(async () => {
    if (uploading || done.current) return;
    setGeneral(null);
    const { errors: errs, body } = buildRequest(f);
    setErrors(errs);
    if (!body) {
      const n = Object.keys(errs).length;
      return toast.error(`${n === 1 ? '1 field needs' : `${n} fields need`} attention`);
    }
    try {
      const r = await api('/platform/society-registrations', { method: 'POST', body });
      done.current = true;
      toast.success(`Sent for approval — reference ${r.referenceCode}`);
      router.replace('/partner/add-society');
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED' || err?.code === 'OWNER_ONLY') {
        refreshProfile().catch(() => {});
        return toast.error(err.code === 'OWNER_ONLY' ? 'Only the platform owner can do this.' : NO_ACCESS);
      }
      const { fields, general: msg } = serverErrors(err, f.sameAsPromoter);
      setErrors(fields);
      setGeneral(msg);
      toast.error(msg || 'Please fix the highlighted fields');
    }
  });

  const errorCount = Object.values(errors).filter(Boolean).length;
  const repName = f.sameAsPromoter ? f.promoterName : f.repName;
  const repPhone = f.sameAsPromoter ? f.promoterPhone : f.repPhone;

  return (
    <PartnerScreen
      area="onboarding"
      title="Add society"
      fallback="/partner/add-society"
      footer={
        manage ? (
          <View style={{ gap: 6 }}>
            {errorCount ? (
              <T size={11.5} weight="semibold" color={colors.danger} accessibilityLiveRegion="polite" testID="partner-add-society-error-count">
                {errorCount === 1 ? '1 field needs attention' : `${errorCount} fields need attention`}
              </T>
            ) : null}
            <Button title={uploading ? 'Wait for the upload…' : 'Send for approval'} icon="paper-plane-outline" variant="brand" loading={busy} disabled={uploading} onPress={submit} testID="partner-add-society-submit" />
          </View>
        ) : null
      }
    >
      {!manage ? (
        <NoAccess message="Adding societies needs “manage” on Add society (onboarding). Ask the platform owner if you need it." />
      ) : (
        <View style={{ gap: 14 }} testID="partner-add-society-form">
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            Add a society on its committee’s behalf. It is sent for approval — the platform owner or another partner approves it, and the first admin then gets an email to set up their account.
          </T>
          {general ? (
            <Hint tone="coral" icon="close-circle-outline">
              {`The society was not sent: ${general}`}
            </Hint>
          ) : null}

          <Section step="1" title="Property">
            <Field label="Society name" value={f.societyName} onChangeText={set('societyName')} maxLength={160} placeholder="e.g. Green Park Residency" error={errors.societyName} testID="partner-add-society-name" />
            <Choice
              label="Type of property"
              options={[
                { value: 'building', label: 'Building' },
                { value: 'plot', label: 'Plot' },
              ]}
              value={f.propertyType}
              onChange={set('propertyType', ['totalUnits', 'totalBuildings', 'totalFloors'])}
              error={errors.propertyType}
              testID="partner-add-society-type"
            />
            <Choice
              label="Society registration status"
              options={[
                { value: 'registered', label: 'Registered' },
                { value: 'unregistered', label: 'Unregistered' },
              ]}
              value={f.registrationStatus}
              onChange={set('registrationStatus')}
              error={errors.registrationStatus}
              testID="partner-add-society-registration"
            />
            <Field label={plot ? 'Total number of plots' : f.propertyType === 'building' ? 'Total number of flats' : 'Total number of flats / plots'} value={f.totalUnits} onChangeText={(v) => set('totalUnits')(digitsOnly(v, 6))} keyboardType="number-pad" maxLength={6} placeholder="e.g. 120" error={errors.totalUnits} testID="partner-add-society-units" />
            {f.propertyType === 'building' ? (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Field label="Total buildings" value={f.totalBuildings} onChangeText={(v) => set('totalBuildings')(digitsOnly(v, 4))} keyboardType="number-pad" maxLength={4} placeholder="e.g. 4" error={errors.totalBuildings} style={{ flex: 1 }} testID="partner-add-society-buildings" />
                <Field label="Total floors" value={f.totalFloors} onChangeText={(v) => set('totalFloors')(digitsOnly(v, 3))} keyboardType="number-pad" maxLength={3} placeholder="e.g. 12" hint="Tallest building" error={errors.totalFloors} style={{ flex: 1 }} testID="partner-add-society-floors" />
              </View>
            ) : null}
          </Section>

          <Section step="2" title="Promoter & builder" subtitle="The chief promoter is the person leading the society. Builder / developer details are only needed if there is one.">
            <Field label="Chief promoter name" value={f.promoterName} onChangeText={setPromoter('promoterName', 'repName')} maxLength={120} autoComplete="off" placeholder="e.g. Rakesh Gupta" error={errors.promoterName} testID="partner-add-society-promoter-name" />
            <Field label="Chief promoter mobile number" prefix="+91" value={f.promoterPhone} onChangeText={(v) => setPromoter('promoterPhone', 'repPhone')(phoneInput(v))} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} autoComplete="off" placeholder="98765 43210" hint="10 digits, starts with 6, 7, 8 or 9" error={errors.promoterPhone} testID="partner-add-society-promoter-phone" />
            <Field label="Builder / developer name (if any)" value={f.builderName} onChangeText={set('builderName')} maxLength={160} autoComplete="off" placeholder="e.g. Sunrise Developers" error={errors.builderName} testID="partner-add-society-builder-name" />
            <Field label="Builder / developer mobile number (if any)" prefix="+91" value={f.builderPhone} onChangeText={(v) => set('builderPhone', ['builderName'])(phoneInput(v))} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} autoComplete="off" placeholder="98765 43210" error={errors.builderPhone} testID="partner-add-society-builder-phone" />
          </Section>

          <Section step="3" title="Address & location">
            <Field label="Property / society address" value={f.addressLine} onChangeText={set('addressLine')} maxLength={300} multiline placeholder="Building / street, landmark" error={errors.addressLine} testID="partner-add-society-address" />
            <Field label="Area / locality (optional)" value={f.area} onChangeText={set('area')} maxLength={120} placeholder="e.g. Salt Lake Sector V" error={errors.area} testID="partner-add-society-area" />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Field label="City" value={f.city} onChangeText={set('city')} maxLength={80} placeholder="e.g. Kolkata" error={errors.city} style={{ flex: 1 }} testID="partner-add-society-city" />
              <Field label="State" value={f.state} onChangeText={set('state')} maxLength={80} placeholder="e.g. West Bengal" error={errors.state} style={{ flex: 1 }} testID="partner-add-society-state" />
            </View>
            <Field label="PIN code" value={f.pincode} onChangeText={(v) => set('pincode')(digitsOnly(v, 6))} keyboardType="number-pad" maxLength={6} placeholder="700091" error={errors.pincode} testID="partner-add-society-pincode" />
            <LocationPicker label="Property / society location" hint="Search the address, use your location when you are at the society, or drag the pin." value={f.location} onChange={set('location')} clearable testID="partner-add-society-location" />
            <FieldError>{errors.location}</FieldError>
          </Section>

          <Section step="4" title="Society contact" subtitle="The society office’s phone and email, shown to the platform team.">
            <Field label="Society phone" value={f.phone} onChangeText={(v) => set('phone')(phoneInput(v))} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} autoComplete="off" placeholder="98765 43210 or 033 2234 5678" hint="A mobile, or a landline with its STD code" error={errors.phone} testID="partner-add-society-phone" />
            <Field label="Society email" value={f.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} autoComplete="off" placeholder="office@society.in" error={errors.email} testID="partner-add-society-email" />
          </Section>

          <Section step="5" title="First society admin" subtitle="After approval this person becomes the society’s first admin and gets an email to set their password.">
            <View testID="partner-add-society-same-as-promoter">
              <ToggleRow label="Same as chief promoter" value={f.sameAsPromoter} onChange={(on) => (setF((x) => ({ ...x, sameAsPromoter: on })), clear(['repName', 'repPhone']))} />
            </View>
            <Field label="Name" value={repName} onChangeText={set('repName')} editable={!f.sameAsPromoter} maxLength={120} autoComplete="off" placeholder="e.g. Anita Das" hint={f.sameAsPromoter ? 'From the chief promoter' : undefined} error={errors.repName} testID="partner-add-society-rep-name" />
            <Field label="Designation (optional)" value={f.repDesignation} onChangeText={set('repDesignation')} maxLength={80} placeholder="e.g. Secretary" error={errors.repDesignation} testID="partner-add-society-rep-designation" />
            <Field label="Mobile number" prefix="+91" value={repPhone} onChangeText={(v) => set('repPhone')(phoneInput(v))} editable={!f.sameAsPromoter} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} autoComplete="off" placeholder="98765 43210" hint={f.sameAsPromoter ? 'From the chief promoter' : '10 digits, starts with 6, 7, 8 or 9'} error={errors.repPhone} testID="partner-add-society-rep-phone" />
            <Field label="Email" value={f.repEmail} onChangeText={set('repEmail')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} autoComplete="off" placeholder="name@example.com" hint="The account setup link is sent here" error={errors.repEmail} testID="partner-add-society-rep-email" />
          </Section>

          <Section step="6" title="Society photos" subtitle={`At least 1, up to ${MAX_PHOTOS}: the building, gate or campus. Photos only, up to ${UPLOAD_MAX_MB} MB each.`} testID="partner-add-society-photos">
            <View style={styles.photos}>
              {f.photos.map((ph, i) => (
                <View key={ph._id} style={styles.photo} testID={`partner-add-society-photo-${i}`}>
                  {ph.localUri ? <Image source={{ uri: ph.localUri }} style={styles.photoImg} resizeMode="cover" accessibilityLabel={`Society photo ${i + 1}`} /> : <Ionicons name="image-outline" size={28} color={colors.goldDark} />}
                  <Pressable onPress={() => !uploading && (setF((x) => ({ ...x, photos: x.photos.filter((y) => y._id !== ph._id) })), clear(['photos']))} hitSlop={6} style={styles.photoRemove} accessibilityRole="button" accessibilityLabel={`Remove society photo ${i + 1}`} testID={`partner-add-society-photo-remove-${i}`}>
                    <Ionicons name="close" size={16} color="#fff" />
                  </Pressable>
                </View>
              ))}
              {photoBusy ? (
                <View style={styles.photo}>
                  <ActivityIndicator color={colors.navy} />
                </View>
              ) : null}
              {f.photos.length < MAX_PHOTOS && !photoBusy ? (
                <Pressable onPress={addPhoto} disabled={uploading} style={({ pressed }) => [styles.photo, styles.photoAdd, errors.photos && { borderColor: colors.danger }, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel="Add a society photo" testID="partner-add-society-photo-add">
                  <Ionicons name="camera-outline" size={24} color={colors.navy} />
                  <T size={11.5} weight="bold" color={colors.navy}>
                    {f.photos.length ? 'Add photo' : 'Add photo *'}
                  </T>
                </Pressable>
              ) : null}
            </View>
            <T size={11.5} color={colors.muted}>{`${f.photos.length}/${MAX_PHOTOS} photos`}</T>
            <FieldError>{errors.photos}</FieldError>
          </Section>

          <Section step="7" title="Layout plan & documents" subtitle="The sanctioned layout plan is required. Add other documents (registration certificate, NOC …) if you have them.">
            <FileRow file={f.layoutPlan} busy={planBusy} label="Sanctioned layout plan" error={errors.layoutPlan} testID="partner-add-society-layout-plan">
              <Button title={f.layoutPlan ? 'Replace' : 'Upload'} variant="alt" small disabled={uploading} onPress={chooseLayoutPlan} style={{ minHeight: 44 }} accessibilityLabel={`${f.layoutPlan ? 'Replace' : 'Upload'} sanctioned layout plan`} testID="partner-add-society-layout-plan-choose" />
              {f.layoutPlan ? <Button title="Remove" variant="danger" small disabled={uploading} onPress={() => set('layoutPlan')(null)} style={{ minHeight: 44 }} accessibilityLabel="Remove sanctioned layout plan" testID="partner-add-society-layout-plan-remove" /> : null}
            </FileRow>
            <FieldError>{errors.layoutPlan}</FieldError>

            <View style={{ gap: 8 }} testID="partner-add-society-documents">
              <T weight="bold" size={12.5} color={colors.textSoft}>{`Other documents (optional) · ${f.documents.length}/${MAX_DOCS}`}</T>
              {f.documents.map((d, i) => (
                <FileRow key={d._id} file={d} label={`Document ${i + 1}`} testID={`partner-add-society-document-${i}`}>
                  <Button title="Remove" variant="danger" small disabled={uploading} onPress={() => setF((x) => ({ ...x, documents: x.documents.filter((y) => y._id !== d._id) }))} style={{ minHeight: 44 }} accessibilityLabel={`Remove document ${i + 1}`} testID={`partner-add-society-document-remove-${i}`} />
                </FileRow>
              ))}
              {docBusy ? <FileRow busy label={`Document ${f.documents.length + 1}`} /> : null}
              {f.documents.length < MAX_DOCS ? <Button title="Add document" icon="attach-outline" variant="outline" small disabled={uploading} onPress={addDocument} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID="partner-add-society-document-add" /> : null}
              <FieldError>{errors.documents}</FieldError>
            </View>
          </Section>

          <Hint icon="shield-checkmark-outline">You can’t approve a society you added — the platform owner or another partner reviews it. Track it under Add society → Added by me.</Hint>
        </View>
      )}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  photo: { width: '47%', aspectRatio: 4 / 3, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  photoImg: { width: '100%', height: '100%' },
  photoAdd: { borderStyle: 'dashed', borderColor: colors.inputBorder, gap: 4 },
  photoRemove: { position: 'absolute', top: 6, right: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
});
