/**
 * Society payout account (skills/society-payouts): the society's own Cashfree Easy Split vendor, so member dues and
 * facility fees settle straight to the society's bank (no NIVASA commission). Pure helpers for the partner app's
 * "Payout KYC" form — same rules as Admin_Panel/src/lib/societyPayout.js; the server stays the authority.
 * PAN / Aadhaar / account number never come back from the server: blank on an edit keeps the saved values.
 */
import { CF_LINES_OF_BUSINESS, gstinProblem } from './cashfree';
import { aadhaarValid, IFSC_RX, isValidEmail, isValidPhone, normalizePhone, PAN_RX } from './validation';

export const SOCIETY_KYC_DOCS = [
  ['panPhoto', 'Society PAN card'],
  ['aadhaarFront', 'Aadhaar · front (signatory)'],
  ['aadhaarBack', 'Aadhaar · back (signatory)'],
];

/** Payout account status → [label, badge tone]. */
export const SOCIETY_PAYOUT_STATUS = {
  not_created: ['Not created', 'neutral'],
  pending: ['Verifying at Cashfree', 'warning'],
  active: ['Active — receiving payments', 'success'],
  failed: ['Needs attention', 'danger'],
  blocked: ['Blocked', 'danger'],
};
export const SOCIETY_KYC_STATUS = { not_submitted: ['KYC not added', 'neutral'], submitted: ['KYC saved', 'warning'], approved: ['KYC verified', 'success'], rejected: ['KYC rejected', 'danger'] };

const blank = (v) => String(v ?? '').trim() === '';
const len = (v, min, max) => {
  const n = String(v ?? '').trim().length;
  return n >= min && n <= max;
};
const digits = (v) => String(v ?? '').replace(/[\s-]/g, '');

/** Form state from GET /platform/societies/:id/payout-kyc. Saved documents become picker values `{ _id, url, mimeType, name }`. */
export function societyKycForm(kyc = {}, society = {}) {
  const doc = (d, label) => (d?._id ? { _id: d._id, url: d.url, mimeType: d.mimeType, name: `Saved ${label.split(' (')[0].toLowerCase()}` } : null);
  return {
    legalName: kyc.legalName || society.name || '',
    accountType: kyc.accountType || 'business',
    lineOfBusiness: kyc.lineOfBusiness || 'Real Estate, Housing, Rentals',
    gstin: kyc.gstin || '',
    address: kyc.address || '',
    city: kyc.city || '',
    contactName: kyc.contactName || '',
    contactEmail: kyc.contactEmail || '',
    contactPhone: kyc.contactPhone || '',
    pan: '',
    aadhaar: '',
    bankAccountHolder: kyc.bankAccountHolder || '',
    bankAccountNumber: '',
    bankAccountConfirm: '',
    bankIfsc: kyc.bankIfsc || '',
    bankName: kyc.bankName || '',
    ...Object.fromEntries(SOCIETY_KYC_DOCS.map(([k, label]) => [k, doc(kyc.documents?.[k], label)])),
  };
}

/** Field errors (empty when valid). `saved` = the masked values the server already has ({ pan, aadhaar, bankAccount }). */
export function societyKycErrors(f, saved = {}) {
  const e = {};
  if (!len(f.legalName, 2, 120)) e.legalName = 'Enter the society’s registered name as on its PAN (2–120 characters)';
  if (!CF_LINES_OF_BUSINESS.includes(f.lineOfBusiness)) e.lineOfBusiness = 'Choose the line of business';
  if (!len(f.contactName, 2, 120)) e.contactName = 'Enter the contact person (secretary / treasurer)';
  if (!isValidEmail(String(f.contactEmail || '').trim())) e.contactEmail = 'Enter a valid email — Cashfree needs it';
  if (!isValidPhone(f.contactPhone)) e.contactPhone = 'Enter a 10-digit mobile number';
  if (String(f.address ?? '').trim().length > 300) e.address = 'Keep the address under 300 characters';
  const pan = String(f.pan ?? '').trim().toUpperCase();
  if (!pan) {
    if (!saved.pan) e.pan = 'Enter the society’s PAN';
  } else if (!PAN_RX.test(pan)) e.pan = 'PAN is 5 letters, 4 digits, 1 letter — e.g. AAACS1234R';
  const gst = gstinProblem(f.gstin, PAN_RX.test(pan) ? pan : '');
  if (gst) e.gstin = gst;
  const aad = digits(f.aadhaar);
  if (!aad) {
    if (!saved.aadhaar) e.aadhaar = 'Enter the Aadhaar number of the authorised signatory';
  } else if (!/^[2-9]\d{11}$/.test(aad) || !aadhaarValid(aad)) e.aadhaar = 'Enter a valid 12-digit Aadhaar number';
  if (!len(f.bankAccountHolder, 2, 120)) e.bankAccountHolder = 'Enter the account holder name exactly as the bank has it';
  const acc = digits(f.bankAccountNumber);
  if (!acc) {
    if (!saved.bankAccount) e.bankAccountNumber = 'Enter the society’s bank account number';
  } else if (!/^\d{9,18}$/.test(acc)) e.bankAccountNumber = 'Account number is 9 to 18 digits';
  else if (digits(f.bankAccountConfirm) !== acc) e.bankAccountConfirm = 'Account numbers do not match';
  if (!IFSC_RX.test(String(f.bankIfsc ?? '').trim().toUpperCase())) e.bankIfsc = 'IFSC is 4 letters, 0, then 6 letters/digits — e.g. HDFC0001234';
  for (const [k, label] of SOCIETY_KYC_DOCS) if (!f[k]?._id) e[k] = `Upload the ${label.split(' (')[0].replace(' · ', ' ').toLowerCase()}`;
  const ids = SOCIETY_KYC_DOCS.map(([k]) => f[k]?._id).filter(Boolean).map(String);
  if (ids.length === 3 && new Set(ids).size !== 3) e.documents = 'Upload a separate file for PAN, Aadhaar front and Aadhaar back';
  return e;
}

/** PUT /platform/societies/:id/payout-kyc body (blank secrets left out so the server keeps them). */
export function societyKycPayload(f) {
  const opt = (v) => (blank(v) ? undefined : String(v).trim());
  return {
    legalName: String(f.legalName).trim(),
    accountType: f.accountType,
    lineOfBusiness: f.lineOfBusiness,
    gstin: blank(f.gstin) ? '' : String(f.gstin).trim().toUpperCase(),
    address: opt(f.address),
    city: opt(f.city),
    contactName: String(f.contactName).trim(),
    contactEmail: String(f.contactEmail).trim(),
    contactPhone: normalizePhone(f.contactPhone),
    pan: blank(f.pan) ? undefined : String(f.pan).trim().toUpperCase(),
    aadhaar: blank(f.aadhaar) ? undefined : digits(f.aadhaar),
    bankAccountHolder: String(f.bankAccountHolder).trim(),
    bankAccountNumber: blank(f.bankAccountNumber) ? undefined : digits(f.bankAccountNumber),
    bankIfsc: String(f.bankIfsc).trim().toUpperCase(),
    bankName: opt(f.bankName),
    ...Object.fromEntries(SOCIETY_KYC_DOCS.map(([k]) => [k, f[k]?._id])),
  };
}
