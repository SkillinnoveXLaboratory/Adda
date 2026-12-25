/**
 * Partner app → Vendors (skills/admin-vendor-onboarding, skills/partner-app). Pure helpers for "Add vendor" and
 * "Enter KYC details" typed on the vendor's behalf: client checks that mirror the server's zod rules (same as
 * Admin_Panel/src/lib/vendorOnboarding.js — the server stays the authority), request bodies, server error → field
 * mapping, and the admin upload (POST /platform/vendors/uploads — /uploads refuses KYC files from non-vendors).
 *
 * Partners are sub-admins: they never send rates (commission / member discount) and never approve KYC — the server
 * answers OWNER_ONLY for both, so the bodies built here leave them out / force `approve: false`.
 */
import { Platform } from 'react-native';
import { File as ExpoFile } from 'expo-file-system';
import { api, ApiError, tokenSecondsLeft } from './api';
import { CF_LINES_OF_BUSINESS, gstinProblem } from './cashfree';
import { aadhaarValid, IFSC_RX, isValidEmail, normalizePhone, PAN_RX } from './validation';

/** KYC status → [label, badge tone]. */
export const KYC_STATUS = {
  not_submitted: ['KYC not submitted', 'neutral'],
  pending: ['KYC pending review', 'warning'],
  approved: ['KYC approved', 'success'],
  rejected: ['KYC rejected', 'danger'],
};
export const kycLabel = (s) => (KYC_STATUS[s] || KYC_STATUS.not_submitted)[0];
export const kycTone = (s) => (KYC_STATUS[s] || KYC_STATUS.not_submitted)[1];

/** Cashfree payout account status → [label, badge tone]. */
export const PAYOUT_STATUS = {
  not_created: ['Not created', 'neutral'],
  pending: ['Pending', 'warning'],
  active: ['Active', 'success'],
  failed: ['Failed', 'danger'],
  blocked: ['Blocked', 'danger'],
};
/** Cashfree document status → [label, tone]. */
export const PAYOUT_DOC_STATUS = { IN_REVIEW: ['In review', 'warning'], VERIFIED: ['Verified', 'success'], ACTION_REQUIRED: ['Rejected', 'danger'], REJECTED: ['Rejected', 'danger'], failed: ['Not uploaded', 'danger'] };

export const KYC_DOC_FIELDS = [
  ['panPhoto', 'PAN card photo'],
  ['aadhaarFront', 'Aadhaar · front'],
  ['aadhaarBack', 'Aadhaar · back'],
];

/** "Priya Sen (Partner)" for addedBy / kycEnteredBy `{ _id, name, role }`. */
export const adminRoleLabel = (role) => (role === 'super_admin' ? 'Owner' : role === 'sub_admin' ? 'Partner' : 'Admin');
export const adminLabel = (a) => (a ? `${a.name || 'Unnamed'} (${adminRoleLabel(a.role)})` : null);

/** "20%" / "12.5%" for a percent number (rates come as percent, e.g. 12.5). */
export const formatPercent = (v) => `${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

const blank = (v) => String(v ?? '').trim() === '';
const lenBetween = (v, min, max) => {
  const n = String(v ?? '').trim().length;
  return n >= min && n <= max;
};
export const kycDigits = (v) => String(v ?? '').replace(/[\s-]/g, '');
const isPan = (v) => PAN_RX.test(String(v ?? '').trim().toUpperCase());
const isIfsc = (v) => IFSC_RX.test(String(v ?? '').trim().toUpperCase());
const isBankAccount = (v) => /^\d{9,18}$/.test(kycDigits(v));

/** Password rule used by the server: ≥ 10 characters, at least one letter and one digit. */
export function passwordProblems(pw) {
  const p = String(pw || '');
  const problems = [];
  if (p.length < 10) problems.push('at least 10 characters');
  if (!/[A-Za-z]/.test(p)) problems.push('at least one letter');
  if (!/\d/.test(p)) problems.push('at least one number');
  return problems;
}

/** A blank KYC form. Documents are upload objects `{ _id, name, mimeType, url?, localUri?, sig? }` or null. */
export const emptyKyc = () => ({
  businessName: '',
  businessType: 'individual',
  lineOfBusiness: '',
  gstin: '',
  city: '',
  address: '',
  pan: '',
  aadhaar: '',
  bankAccountHolder: '',
  bankAccountNumber: '',
  bankAccountConfirm: '',
  bankIfsc: '',
  bankName: '',
  panPhoto: null,
  aadhaarFront: null,
  aadhaarBack: null,
  vendorConsent: false,
});

/** Existing vendor document → form value (the vendor's own files may be reused; the server accepts them). */
export const docValue = (d, label) => (d?._id ? { _id: d._id, name: `Current ${label.toLowerCase()}`, mimeType: d.mimeType, url: d.url } : null);

/** KYC form prefilled from a vendor profile for "Edit KYC details". Full numbers are never prefilled (they're masked). */
export const kycFromProfile = (p) => ({
  ...emptyKyc(),
  businessName: p?.businessName || '',
  businessType: p?.businessType || 'individual',
  lineOfBusiness: p?.lineOfBusiness || '',
  gstin: p?.gstin || '',
  city: p?.city || '',
  address: p?.address || '',
  bankAccountHolder: p?.bankAccountHolder || '',
  bankIfsc: p?.bankIfsc || '',
  bankName: p?.bankName || '',
  ...Object.fromEntries(KYC_DOC_FIELDS.map(([key, label]) => [key, docValue(p?.documents?.[key], label)])),
});

/** KYC section errors, keyed by field name (empty object when valid). */
export function kycErrors(k) {
  const e = {};
  if (!lenBetween(k.businessName, 2, 120)) e.businessName = 'Enter the business or full name as on PAN (2–120 characters)';
  if (!['individual', 'business'].includes(k.businessType)) e.businessType = 'Choose individual or business';
  if (!CF_LINES_OF_BUSINESS.includes(k.lineOfBusiness)) e.lineOfBusiness = 'Choose the line of business (Cashfree needs it for payouts)';
  if (!lenBetween(k.city, 2, 80)) e.city = 'Enter the city (2–80 characters)';
  if (String(k.address ?? '').trim().length > 300) e.address = 'Keep the address under 300 characters';
  if (blank(k.pan)) e.pan = 'Enter the PAN';
  else if (!isPan(k.pan)) e.pan = 'PAN is 5 letters, 4 digits, 1 letter — e.g. ABCDE1234F';
  const gst = gstinProblem(k.gstin, isPan(k.pan) ? k.pan : '');
  if (gst) e.gstin = gst;
  const aad = kycDigits(k.aadhaar);
  if (!aad) e.aadhaar = 'Enter the Aadhaar number';
  else if (!/^\d{12}$/.test(aad)) e.aadhaar = 'Aadhaar is 12 digits';
  else if (!/^[2-9]/.test(aad)) e.aadhaar = 'Aadhaar never starts with 0 or 1 — check the number';
  else if (!aadhaarValid(aad)) e.aadhaar = 'This Aadhaar number fails the checksum — one digit is probably mistyped';
  if (!lenBetween(k.bankAccountHolder, 2, 120)) e.bankAccountHolder = 'Enter the account holder name (2–120 characters)';
  if (blank(k.bankAccountNumber)) e.bankAccountNumber = 'Enter the bank account number';
  else if (!isBankAccount(k.bankAccountNumber)) e.bankAccountNumber = 'Account number is 9 to 18 digits';
  if (!e.bankAccountNumber) {
    if (blank(k.bankAccountConfirm)) e.bankAccountConfirm = 'Re-enter the account number';
    else if (kycDigits(k.bankAccountConfirm) !== kycDigits(k.bankAccountNumber)) e.bankAccountConfirm = 'Account numbers do not match';
  }
  if (blank(k.bankIfsc)) e.bankIfsc = 'Enter the IFSC';
  else if (!isIfsc(k.bankIfsc)) e.bankIfsc = 'IFSC is 4 letters, 0, then 6 letters/digits — e.g. SBIN0001234';
  if (String(k.bankName ?? '').trim().length > 120) e.bankName = 'Keep the bank name under 120 characters';
  for (const [key, label] of KYC_DOC_FIELDS) if (!k[key]?._id) e[key] = `Upload the ${label.replace(' · ', ' ').toLowerCase()}`;
  const docs = KYC_DOC_FIELDS.map(([key]) => k[key]).filter((d) => d?._id);
  const sameId = new Set(docs.map((d) => String(d._id))).size !== docs.length;
  const sigs = docs.map((d) => d.sig).filter(Boolean);
  const sameFile = new Set(sigs).size !== sigs.length;
  if (docs.length === 3 && (sameId || sameFile)) e.documents = 'Upload a separate file for PAN, Aadhaar front and Aadhaar back';
  if (k.vendorConsent !== true) e.vendorConsent = 'Confirm that the vendor agreed to KYC verification';
  return e;
}

/** KycDetails request body (PUT /platform/vendors/:id/kyc-details, or `kyc` in POST /platform/vendors). Never approves. */
export function kycPayload(k) {
  const opt = (v) => (blank(v) ? undefined : String(v).trim());
  return {
    businessName: String(k.businessName).trim(),
    businessType: k.businessType,
    lineOfBusiness: k.lineOfBusiness,
    gstin: blank(k.gstin) ? undefined : String(k.gstin).trim().toUpperCase(),
    city: String(k.city).trim(),
    address: opt(k.address),
    pan: String(k.pan).trim().toUpperCase(),
    aadhaar: kycDigits(k.aadhaar),
    bankAccountHolder: String(k.bankAccountHolder).trim(),
    bankAccountNumber: kycDigits(k.bankAccountNumber),
    bankIfsc: String(k.bankIfsc).trim().toUpperCase(),
    bankName: opt(k.bankName),
    panPhoto: k.panPhoto._id,
    aadhaarFront: k.aadhaarFront._id,
    aadhaarBack: k.aadhaarBack._id,
    vendorConsent: k.vendorConsent === true,
    approve: false, // only the platform owner approves KYC (server: OWNER_ONLY)
  };
}

/** A blank "Add vendor" form (account + shop). KYC lives in its own object (emptyKyc). Location = LocationPicker value. */
export const emptyVendor = () => ({ name: '', phone: '', email: '', password: '', confirm: '', shopName: '', logo: null, location: null });

/** LocationPicker value → request location (undefined when none). */
export function locationPayload(loc) {
  if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return undefined;
  const label = String(loc.label ?? '').trim().slice(0, 200);
  return { lat: Number(loc.lat), lng: Number(loc.lng), ...(label ? { label } : {}) };
}

/** Validates the whole "Add vendor" form → { errors, body }. body is null while anything is invalid. `kyc` null = no KYC now. */
export function vendorPayload(v, kyc) {
  const errors = {};
  if (!lenBetween(v.name, 2, 120)) errors.name = 'Enter the vendor’s full name (2–120 characters)';
  if (blank(v.phone)) errors.phone = 'Enter the vendor’s mobile number';
  else if (!/^[6-9]\d{9}$/.test(normalizePhone(v.phone))) errors.phone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
  if (blank(v.email)) errors.email = 'Enter an email address (Cashfree needs it for payouts)';
  else if (!isValidEmail(v.email) || String(v.email).trim().length > 200) errors.email = 'Enter a valid email address, e.g. name@example.com';
  const problems = passwordProblems(v.password);
  if (problems.length) errors.password = `Password needs ${problems.join(', ')}`;
  else if (String(v.password).length > 200) errors.password = 'Password is too long (max 200 characters)';
  if (!v.confirm) errors.confirm = 'Re-enter the password';
  else if (v.confirm !== v.password) errors.confirm = 'Passwords do not match';
  if (!blank(v.shopName) && !lenBetween(v.shopName, 2, 80)) errors.shopName = 'Shop name is 2–80 characters';
  if (kyc) Object.assign(errors, kycErrors(kyc));
  if (Object.keys(errors).length) return { errors, body: null };
  const body = { name: String(v.name).trim(), phone: normalizePhone(v.phone), email: String(v.email).trim().toLowerCase(), password: v.password };
  if (!blank(v.shopName)) body.shopName = String(v.shopName).trim();
  if (v.logo?._id) body.logoId = v.logo._id;
  const location = locationPayload(v.location);
  if (location) body.location = location;
  if (kyc) body.kyc = kycPayload(kyc);
  return { errors, body };
}

/** Server field path → form field name (strips "kyc.", maps logoId / location.*). */
export function fieldFromPath(path) {
  const p = String(path || '').replace(/^kyc\./, '');
  if (p === 'logoId') return 'logo';
  if (p.startsWith('location')) return 'location';
  return p.split('.')[0] || null;
}

/**
 * ApiError → { fields: { field: message }, general: message|null }.
 * 400 VALIDATION_ERROR details → fields; 409 ACCOUNT_EXISTS → phone, EMAIL_EXISTS → email; known 400 messages
 * (documents, logo, password strength) → their field; anything else → general.
 */
export function serverErrors(err) {
  const fields = {};
  if (!err) return { fields, general: null };
  if (err.code === 'ACCOUNT_EXISTS') fields.phone = 'An account with this mobile number already exists';
  else if (err.code === 'EMAIL_EXISTS') fields.email = 'An account with this email already exists';
  else if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details) && err.details.length) {
    for (const d of err.details) {
      const f = fieldFromPath(d.path);
      if (f && !fields[f]) fields[f] = d.message;
    }
  } else if (err.status === 400) {
    const m = String(err.message || '');
    if (/separate photo|KYC documents/i.test(m)) fields.documents = m;
    else if (/shop logo/i.test(m)) fields.logo = m;
    else if (/^Password/i.test(m)) fields.password = m;
  }
  if (Object.keys(fields).length) return { fields, general: null };
  return { fields, general: err.message || 'Something went wrong. Please try again.' };
}

// ---------- admin uploads (KYC documents / shop logo) ----------
export const UPLOAD_MAX_MB = 8;
const UPLOAD_TIMEOUT_MS = 90_000;

function uploadForm(asset, purpose) {
  const form = new FormData();
  const name = asset.fileName || asset.name || `upload-${Date.now()}.${(asset.mimeType || 'image/jpeg').split('/')[1] || 'jpg'}`;
  if (asset.file) form.append('file', asset.file, name);
  else if (Platform.OS === 'web') form.append('file', { uri: asset.uri, name, type: asset.mimeType || 'image/jpeg' });
  else form.append('file', new ExpoFile(asset.uri), name); // expo/fetch can't send RN { uri, name, type } parts (see lib/api.js)
  form.append('purpose', purpose);
  return form;
}

/** A cheap authenticated call: renews an expired access token through api()'s refresh-and-retry. */
const touchSession = () => api('/me').catch(() => null);

/**
 * Uploads one picked file as the admin: POST /platform/vendors/uploads (vendors.manage), purpose 'kyc' | 'vendor_logo'.
 * Renews the session first when the token is about to expire (a big upload against an expired token shows up on
 * Android as a dropped connection, never as 401), and retries once after a dropped connection.
 * Returns { _id, url, mimeType, size, purpose, sig } — `sig` (name + size) catches the same file picked twice.
 */
export async function uploadVendorFile(asset, purpose, endpoint = '/platform/vendors/uploads') {
  const size = asset.fileSize ?? asset.size;
  if (size && size > UPLOAD_MAX_MB * 1024 * 1024) throw new ApiError(400, 'FILE_TOO_LARGE', `${asset.fileName || asset.name || 'This file'} is larger than ${UPLOAD_MAX_MB} MB`);
  if (tokenSecondsLeft() < 60) await touchSession();
  const send = () => api(endpoint, { method: 'POST', body: uploadForm(asset, purpose), timeoutMs: UPLOAD_TIMEOUT_MS });
  let media;
  try {
    media = await send();
  } catch (err) {
    if (err?.code !== 'NETWORK') throw err;
    await touchSession();
    try {
      media = await send();
    } catch (retryErr) {
      if (retryErr?.code === 'NETWORK') throw new ApiError(0, 'NETWORK', 'The file could not be uploaded. Check your connection (Wi-Fi works best for large photos) and try again.');
      throw retryErr;
    }
  }
  return { ...media, localUri: asset.uri, name: asset.fileName || asset.name || null, sig: size ? `${asset.fileName || asset.name || ''}:${size}` : null };
}
