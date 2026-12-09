/**
 * Withdrawal requests (delivery partner wallet, skills/delivery-partners): validates the form against what can be
 * withdrawn and builds the POST body. Rupees in the form, integer paise to the server.
 */
export const UPI_RX = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/i;
const IFSC_RX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export const emptyWithdrawal = () => ({ amount: '', method: 'upi', upiId: '', accountHolder: '', accountNumber: '', ifsc: '', note: '' });

export function toPaise(input) {
  const s = String(input ?? '').replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function withdrawalPayload(f, availablePaise) {
  const errors = {};
  const amountPaise = toPaise(f.amount);
  if (amountPaise === null) errors.amount = 'Enter an amount in rupees, e.g. 500 or 499.50';
  else if (amountPaise < 100) errors.amount = 'The smallest withdrawal is ₹1';
  else if (amountPaise > availablePaise) errors.amount = `You can withdraw up to ₹${(availablePaise / 100).toFixed(2)}`;
  if (f.method === 'upi') {
    if (!String(f.upiId || '').trim()) errors.upiId = 'Enter your UPI ID';
    else if (!UPI_RX.test(String(f.upiId).trim())) errors.upiId = 'Enter a valid UPI ID, e.g. name@okaxis';
  } else {
    if (String(f.accountHolder || '').trim().length < 2) errors.accountHolder = 'Enter the account holder name as the bank has it';
    if (!/^\d{9,18}$/.test(String(f.accountNumber || '').replace(/[\s-]/g, ''))) errors.accountNumber = 'Enter the bank account number (9 to 18 digits)';
    if (!IFSC_RX.test(String(f.ifsc || '').trim().toUpperCase())) errors.ifsc = 'Enter the IFSC, e.g. SBIN0001234 (11 characters, 5th is zero)';
  }
  if (Object.keys(errors).length) return { errors, body: null };
  const note = String(f.note || '').trim() || undefined;
  const body =
    f.method === 'upi'
      ? { amountPaise, method: 'upi', upiId: String(f.upiId).trim().toLowerCase(), note }
      : { amountPaise, method: 'bank', accountHolder: String(f.accountHolder).trim(), accountNumber: String(f.accountNumber).replace(/[\s-]/g, ''), ifsc: String(f.ifsc).trim().toUpperCase(), note };
  return { errors, body };
}

export const WITHDRAWAL_STATUS = { requested: ['Waiting for the shop', 'warning'], paid: ['Paid', 'success'], rejected: ['Rejected', 'danger'] };

export function payToLabel(p) {
  if (!p) return '—';
  if (p.method === 'upi') return `UPI ${p.upiId || ''}`.trim();
  return [`A/c ${p.accountNumber || (p.accountLast4 ? `••${p.accountLast4}` : '')}`, p.ifsc, p.accountHolder].filter(Boolean).join(' · ');
}
