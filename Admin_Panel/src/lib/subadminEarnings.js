import { rupeesToPaise } from './format.js';
import { isBankAccount, isIfsc, kycDigits } from './validation.js';

/**
 * Sub-admin earnings (skills/subadmin-earnings): the owner gives a sub-admin a share of NIVASA's net on the vendors
 * that sub-admin added; the sub-admin requests a withdrawal and the owner pays it outside NIVASA, then marks it paid.
 */
export const WITHDRAWAL_STATUS = {
  requested: ['Waiting for the owner', 'warning'],
  paid: ['Paid', 'success'],
  rejected: ['Rejected', 'danger'],
};

export const UPI_RX = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/i;

export const emptyWithdrawal = () => ({ amount: '', method: 'upi', upiId: '', accountHolder: '', accountNumber: '', ifsc: '', note: '' });

/** Validates the withdrawal form against what can be withdrawn → { errors, body } (body null while invalid). */
export function withdrawalPayload(f, availablePaise) {
  const errors = {};
  const amountPaise = rupeesToPaise(f.amount);
  if (amountPaise === null) errors.amount = 'Enter an amount in rupees, e.g. 500 or 499.50';
  else if (amountPaise < 100) errors.amount = 'The smallest withdrawal is ₹1';
  else if (amountPaise > availablePaise) errors.amount = `You can withdraw up to ₹${(availablePaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (f.method === 'upi') {
    if (!String(f.upiId || '').trim()) errors.upiId = 'Enter your UPI ID';
    else if (!UPI_RX.test(String(f.upiId).trim())) errors.upiId = 'Enter a valid UPI ID, e.g. name@okaxis';
  } else {
    if (String(f.accountHolder || '').trim().length < 2) errors.accountHolder = 'Enter the account holder name as the bank has it';
    if (!isBankAccount(f.accountNumber)) errors.accountNumber = 'Enter the bank account number (9 to 18 digits)';
    if (!isIfsc(f.ifsc)) errors.ifsc = 'Enter the IFSC, e.g. SBIN0001234 (11 characters, 5th is zero)';
  }
  if (String(f.note || '').length > 300) errors.note = 'Keep the note under 300 characters';
  if (Object.keys(errors).length) return { errors, body: null };
  const note = String(f.note || '').trim() || undefined;
  const body =
    f.method === 'upi'
      ? { amountPaise, method: 'upi', upiId: String(f.upiId).trim().toLowerCase(), note }
      : { amountPaise, method: 'bank', accountHolder: String(f.accountHolder).trim(), accountNumber: kycDigits(f.accountNumber), ifsc: String(f.ifsc).trim().toUpperCase(), note };
  return { errors, body };
}

/** "UPI name@okaxis" / "A/c ••9012 · HDFC0000001 · Asha" */
export function payToLabel(p) {
  if (!p) return '—';
  if (p.method === 'upi') return `UPI ${p.upiId || ''}`.trim();
  return [`A/c ${p.accountNumber || (p.accountLast4 ? `••${p.accountLast4}` : '')}`, p.ifsc, p.accountHolder].filter(Boolean).join(' · ');
}
