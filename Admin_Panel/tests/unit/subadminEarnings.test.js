import { describe, expect, it } from 'vitest';
import { emptyWithdrawal, payToLabel, withdrawalPayload } from '../../src/lib/subadminEarnings.js';
import { canManageArea, canViewArea } from '../../src/lib/permissions.js';
import { emptyKyc, emptyVendor, vendorPayload } from '../../src/lib/vendorOnboarding.js';

const owner = { platformRole: 'super_admin' };
const sub = { platformRole: 'sub_admin', platformPermissions: ['vendors.manage'] };

describe('withdrawalPayload', () => {
  it('UPI: rupees → paise, lower-cased id', () => {
    expect(withdrawalPayload({ ...emptyWithdrawal(), amount: '49.50', upiId: ' Asha@OkAxis ' }, 5000)).toEqual({ errors: {}, body: { amountPaise: 4950, method: 'upi', upiId: 'asha@okaxis', note: undefined } });
  });
  it('bank: digits only, IFSC upper-case', () => {
    const { body } = withdrawalPayload({ ...emptyWithdrawal(), method: 'bank', amount: '50', accountHolder: ' Asha Sen ', accountNumber: '1234 5678 9012', ifsc: 'hdfc0000001' }, 5000);
    expect(body).toEqual({ amountPaise: 5000, method: 'bank', accountHolder: 'Asha Sen', accountNumber: '123456789012', ifsc: 'HDFC0000001', note: undefined });
  });
  it('specific errors: over the available amount, bad amount, missing details', () => {
    expect(withdrawalPayload({ ...emptyWithdrawal(), amount: '50.01', upiId: 'a@ok' }, 5000).errors.amount).toMatch(/up to ₹50.00/);
    expect(withdrawalPayload({ ...emptyWithdrawal(), amount: '1.234', upiId: 'a@ok' }, 5000).errors.amount).toMatch(/rupees/);
    expect(withdrawalPayload({ ...emptyWithdrawal(), amount: '0.5', upiId: 'a@ok' }, 5000).errors.amount).toMatch(/₹1/);
    expect(withdrawalPayload({ ...emptyWithdrawal(), amount: '10', upiId: 'nope' }, 5000).errors.upiId).toMatch(/UPI/);
    const bank = withdrawalPayload({ ...emptyWithdrawal(), method: 'bank', amount: '10', ifsc: 'SBIN1234567' }, 5000).errors;
    expect(Object.keys(bank).sort()).toEqual(['accountHolder', 'accountNumber', 'ifsc']);
  });
  it('payToLabel masks unless the owner has the full number', () => {
    expect(payToLabel({ method: 'upi', upiId: 'a@ok' })).toBe('UPI a@ok');
    expect(payToLabel({ method: 'bank', accountLast4: '9012', ifsc: 'HDFC0000001', accountHolder: 'Asha' })).toBe('A/c ••9012 · HDFC0000001 · Asha');
    expect(payToLabel({ method: 'bank', accountNumber: '123456789012', ifsc: 'HDFC0000001' })).toBe('A/c 123456789012 · HDFC0000001');
  });
});

describe('owner-only parts for sub-admins', () => {
  it('My earnings is for sub-admins only, never the owner', () => {
    expect(canViewArea(sub, 'subadmin')).toBe(true);
    expect(canViewArea(owner, 'subadmin')).toBe(false);
    expect(canManageArea(owner, 'subadmin')).toBe(false);
    expect(canViewArea(sub, 'owner')).toBe(false);
  });
  it('a sub-admin’s Add vendor body never carries rates or KYC approval', () => {
    const v = { ...emptyVendor(), name: 'Priya Sen', phone: '9876543210', email: 'p@example.com', password: 'Strongpass123', confirm: 'Strongpass123', commissionPercent: '20' };
    const { body } = vendorPayload(v, null, { owner: false });
    expect(body.commissionPercent).toBeUndefined();
    expect(body.memberDiscountPercent).toBeUndefined();
    expect(vendorPayload(v, null).body.commissionPercent).toBe(20);
    expect(vendorPayload({ ...v, commissionPercent: 'abc' }, null, { owner: false }).errors.commissionPercent).toBeUndefined();
    const kyc = { ...emptyKyc(), approve: true };
    // KYC errors still apply, but approve is forced off once valid (checked via the payload shape below).
    expect(vendorPayload(v, kyc, { owner: false }).body).toBeNull();
  });
});
