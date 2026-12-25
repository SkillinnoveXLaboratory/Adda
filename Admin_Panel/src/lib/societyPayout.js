/**
 * Society payout account (skills/society-payouts): pure helpers for the society's Cashfree Easy Split KYC form.
 * Mirrors the server's zod rules (the server stays the authority). PAN / Aadhaar / account number are never sent
 * back by the server; leaving them blank on an edit keeps the saved values.
 */
import { isAadhaar, isBankAccount, isEmail, isIfsc, isIndianMobile, isPan, kycDigits, normalizePhone } from './validation.js';
import { CF_LINES_OF_BUSINESS, gstinProblem } from './vendorOnboarding.js';

export const SOCIETY_KYC_DOCS = [
  ['panPhoto', 'PAN card'],
  ['aadhaarFront', 'Aadhaar · front'],
  ['aadhaarBack', 'Aadhaar · back'],
];

export const PAYOUT_STATUS = {
  not_created: ['Not created', 'neutral'],
  pending: ['Verifying at Cashfree', 'warning'],
  active: ['Active — receiving payments', 'success'],
  failed: ['Needs attention', 'danger'],
  blocked: ['Blocked', 'danger'],
};

const blank = (v) => String(v ?? '').trim() === '';
const len = (v, min, max) => {
  const n = String(v ?? '').trim().length;
  return n >= min && n <= max;
};

/** Form state from GET /platform/societies/:id/payout-kyc (`kyc`). Saved documents become upload-like objects. */
export function kycForm(kyc = {}, society = {}, href = (u) => u) {
  const doc = (d, name) => (d?._id ? { _id: d._id, name, mimeType: d.mimeType, preview: d.mimeType === 'application/pdf' ? null : href(d.url), saved: true } : null);
  return {
    legalName: kyc.legalName || society.name || '',
    accountType: kyc.accountType || 'business',
    lineOfBusiness: kyc.lineOfBusiness || 'Real Estate, Housing, Rentals',
    gstin: kyc.gstin || '',
    address: kyc.address || '',
    city: kyc.city || society.city || '',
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
    ...Object.fromEntries(SOCIETY_KYC_DOCS.map(([k, label]) => [k, doc(kyc.documents?.[k], `Saved ${label}`)])),
  };
}

/** Field errors (empty object when valid). `saved` = what the server already has ({ pan, aadhaar, bankAccount } masks). */
export function kycFormErrors(f, saved = {}) {
  const e = {};
  if (!len(f.legalName, 2, 120)) e.legalName = 'Enter the society’s registered name as on its PAN (2–120 characters)';
  if (!['individual', 'business'].includes(f.accountType)) e.accountType = 'Choose business or individual';
  if (!CF_LINES_OF_BUSINESS.includes(f.lineOfBusiness)) e.lineOfBusiness = 'Choose the line of business';
  if (!len(f.contactName, 2, 120)) e.contactName = 'Enter the contact person (secretary / treasurer)';
  if (!isEmail(f.contactEmail)) e.contactEmail = 'Enter a valid email — Cashfree needs it';
  if (!isIndianMobile(f.contactPhone)) e.contactPhone = 'Enter a 10-digit mobile number';
  if (String(f.address ?? '').trim().length > 300) e.address = 'Keep the address under 300 characters';
  if (blank(f.pan)) {
    if (!saved.pan) e.pan = 'Enter the society’s PAN';
  } else if (!isPan(f.pan)) e.pan = 'PAN is 5 letters, 4 digits, 1 letter — e.g. AAACS1234R';
  const gst = gstinProblem(f.gstin, isPan(f.pan) ? f.pan : '');
  if (gst) e.gstin = gst;
  const aad = kycDigits(f.aadhaar);
  if (!aad) {
    if (!saved.aadhaar) e.aadhaar = 'Enter the Aadhaar number of the authorised signatory';
  } else if (!isAadhaar(aad)) e.aadhaar = 'Enter a valid 12-digit Aadhaar number';
  if (!len(f.bankAccountHolder, 2, 120)) e.bankAccountHolder = 'Enter the account holder name exactly as the bank has it';
  if (blank(f.bankAccountNumber)) {
    if (!saved.bankAccount) e.bankAccountNumber = 'Enter the society’s bank account number';
  } else if (!isBankAccount(f.bankAccountNumber)) e.bankAccountNumber = 'Account number is 9 to 18 digits';
  else if (kycDigits(f.bankAccountConfirm) !== kycDigits(f.bankAccountNumber)) e.bankAccountConfirm = 'Account numbers do not match';
  if (!isIfsc(f.bankIfsc)) e.bankIfsc = 'IFSC is 4 letters, 0, then 6 letters/digits — e.g. HDFC0001234';
  for (const [k, label] of SOCIETY_KYC_DOCS) if (!f[k]?._id) e[k] = `Upload the ${label.replace(' · ', ' ').toLowerCase()}`;
  const ids = SOCIETY_KYC_DOCS.map(([k]) => f[k]?._id).filter(Boolean).map(String);
  if (ids.length === 3 && new Set(ids).size !== 3) e.documents = 'Upload a separate file for PAN, Aadhaar front and Aadhaar back';
  return e;
}

/** PUT /platform/societies/:id/payout-kyc body. Blank secrets are left out (server keeps the saved ones). */
export function kycFormPayload(f) {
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
    aadhaar: blank(f.aadhaar) ? undefined : kycDigits(f.aadhaar),
    bankAccountHolder: String(f.bankAccountHolder).trim(),
    bankAccountNumber: blank(f.bankAccountNumber) ? undefined : kycDigits(f.bankAccountNumber),
    bankIfsc: String(f.bankIfsc).trim().toUpperCase(),
    bankName: opt(f.bankName),
    ...Object.fromEntries(SOCIETY_KYC_DOCS.map(([k]) => [k, f[k]?._id])),
  };
}
