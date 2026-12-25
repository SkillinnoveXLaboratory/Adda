import { describe, expect, it } from 'vitest';
import { kycForm, kycFormErrors, kycFormPayload } from '../../src/lib/societyPayout.js';

const doc = (id) => ({ _id: id, url: `/media/${id}`, mimeType: 'image/png' });
const filled = () => ({
  ...kycForm({}, { name: 'Green Park CHS', city: 'Pune' }),
  contactName: 'Meera Rao',
  contactEmail: 'office@greenpark.in',
  contactPhone: '98220 12345',
  pan: 'aaacs1234r',
  aadhaar: '2345 6789 0124',
  bankAccountHolder: 'Green Park CHS',
  bankAccountNumber: '500200123456',
  bankAccountConfirm: '500200123456',
  bankIfsc: 'hdfc0001234',
  panPhoto: { _id: 'a' },
  aadhaarFront: { _id: 'b' },
  aadhaarBack: { _id: 'c' },
});

describe('society payout KYC form', () => {
  it('prefills from the society and defaults to business / real estate', () => {
    const f = kycForm({}, { name: 'Green Park CHS', city: 'Pune' });
    expect(f).toMatchObject({ legalName: 'Green Park CHS', city: 'Pune', accountType: 'business', lineOfBusiness: 'Real Estate, Housing, Rentals', pan: '' });
  });
  it('a blank new form lists every required field', () => {
    const e = kycFormErrors(kycForm({}, {}), {});
    for (const k of ['legalName', 'contactName', 'contactEmail', 'contactPhone', 'pan', 'aadhaar', 'bankAccountHolder', 'bankAccountNumber', 'bankIfsc', 'panPhoto', 'aadhaarFront', 'aadhaarBack']) expect(e[k]).toBeTruthy();
  });
  it('rejects a mistyped Aadhaar, mismatched account confirm and a GSTIN of another PAN', () => {
    const e = kycFormErrors({ ...filled(), aadhaar: '234567890125', bankAccountConfirm: '500200123457', gstin: '27ABCDE1234F1Z5' });
    expect(e.aadhaar).toBeTruthy();
    expect(e.bankAccountConfirm).toBeTruthy();
    expect(e.gstin).toMatch(/different PAN/);
  });
  it('same file for two documents is refused', () => {
    expect(kycFormErrors({ ...filled(), aadhaarBack: { _id: 'a' } }).documents).toBeTruthy();
  });
  it('payload normalises values', () => {
    const f = filled();
    expect(kycFormErrors(f)).toEqual({});
    expect(kycFormPayload(f)).toMatchObject({ pan: 'AAACS1234R', aadhaar: '234567890124', bankIfsc: 'HDFC0001234', contactPhone: '9822012345', bankAccountNumber: '500200123456', gstin: '', panPhoto: 'a' });
  });
  it('editing saved KYC: blank secrets are kept (left out of the body)', () => {
    const saved = { pan: '••••••234R', aadhaar: 'XXXX XXXX 0124', bankAccount: '••••••3456', legalName: 'Green Park CHS', contactName: 'Meera', contactEmail: 'o@g.in', contactPhone: '9822012345', bankAccountHolder: 'Green Park CHS', bankIfsc: 'HDFC0001234', documents: { panPhoto: doc('a'), aadhaarFront: doc('b'), aadhaarBack: doc('c') } };
    const f = kycForm(saved, {});
    expect(f.panPhoto).toMatchObject({ _id: 'a', saved: true, preview: '/media/a' });
    expect(kycFormErrors(f, saved)).toEqual({});
    const body = kycFormPayload(f);
    expect(body.pan).toBeUndefined();
    expect(body.aadhaar).toBeUndefined();
    expect(body.bankAccountNumber).toBeUndefined();
  });
});
