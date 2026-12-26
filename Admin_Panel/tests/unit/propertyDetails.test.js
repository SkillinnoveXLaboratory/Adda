import { describe, expect, it } from 'vitest';
import { EMPTY_PROPERTY, propertyErrors, propertyFieldFromPath, propertyPayload, propertyRows, unitsLabel } from '../../src/lib/propertyDetails.js';
import { emptySociety, societyPayload, societyServerErrors } from '../../src/lib/addSociety.js';

const building = { ...EMPTY_PROPERTY, propertyType: 'building', registrationStatus: 'registered', totalUnits: '120', totalBuildings: '4', totalFloors: '12', promoterName: 'Kiran Joshi', promoterPhone: '+91 98765 43210' };
const plot = { ...EMPTY_PROPERTY, propertyType: 'plot', registrationStatus: 'unregistered', totalUnits: '60', totalBuildings: '3', totalFloors: '9', promoterName: 'Asha Rao', promoterPhone: '9123456780' };

describe('property details', () => {
  it('requires type, status, units, promoter; buildings + floors only for a building', () => {
    const e = propertyErrors(EMPTY_PROPERTY);
    expect(Object.keys(e).sort()).toEqual(['promoterName', 'promoterPhone', 'propertyType', 'registrationStatus', 'totalBuildings', 'totalFloors', 'totalUnits'].sort());
    expect(propertyErrors(building)).toEqual({});
    expect(propertyErrors({ ...plot, totalBuildings: '', totalFloors: '' })).toEqual({});
    expect(propertyErrors({ ...building, totalFloors: '' }).totalFloors).toBe('Enter the number of floors');
  });
  it('labels #3 by type and checks whole numbers in range', () => {
    expect(unitsLabel('plot')).toBe('Total number of plots');
    expect(unitsLabel('building')).toBe('Total number of flats');
    expect(propertyErrors({ ...plot, totalUnits: '' }).totalUnits).toBe('Enter the number of plots');
    expect(propertyErrors({ ...building, totalUnits: '2.5' }).totalUnits).toMatch(/whole number of flats/);
    expect(propertyErrors({ ...building, totalFloors: '201' }).totalFloors).toMatch(/1–200/);
    expect(propertyErrors({ ...building, totalBuildings: '0' }).totalBuildings).toMatch(/1–1000/);
  });
  it('builder is optional; a builder mobile needs a valid number and a name', () => {
    expect(propertyErrors({ ...building, builderName: 'Sunrise Developers' })).toEqual({});
    expect(propertyErrors({ ...building, builderPhone: '9876543210' }).builderName).toBe('Enter the builder / developer name');
    expect(propertyErrors({ ...building, builderName: 'X', builderPhone: '12345' }).builderPhone).toMatch(/10-digit/);
    expect(propertyErrors({ ...building, promoterPhone: '5876543210' }).promoterPhone).toMatch(/starts with 6, 7, 8 or 9/);
  });
  it('payload: numbers, normalised phones, plot drops buildings / floors, builder only when given', () => {
    expect(propertyPayload(building)).toEqual({ totalUnits: 120, propertyDetails: { propertyType: 'building', registrationStatus: 'registered', totalBuildings: 4, totalFloors: 12, chiefPromoter: { name: 'Kiran Joshi', phone: '9876543210' } } });
    const p = propertyPayload({ ...plot, builderName: ' Sunrise ', builderPhone: '09876543210' });
    expect(p.totalUnits).toBe(60);
    expect(p.propertyDetails.totalBuildings).toBeUndefined();
    expect(p.propertyDetails.totalFloors).toBeUndefined();
    expect(p.propertyDetails.builder).toEqual({ name: 'Sunrise', phone: '9876543210' });
  });
  it('maps server paths and shows stored facts without guessing', () => {
    expect(propertyFieldFromPath('propertyDetails.chiefPromoter.phone')).toBe('promoterPhone');
    expect(propertyFieldFromPath('propertyDetails.builder.name')).toBe('builderName');
    expect(propertyFieldFromPath('societyName')).toBeNull();
    const rows = Object.fromEntries(propertyRows({ totalUnits: 60, propertyDetails: { propertyType: 'plot', registrationStatus: 'registered', chiefPromoter: { name: 'Asha', phone: '9123456780' } } }));
    expect(rows['Total number of plots']).toBe('60');
    expect(rows['Total buildings']).toBeUndefined();
    expect(rows['Builder / developer']).toBe('None');
    expect(Object.fromEntries(propertyRows({ totalUnits: 10 }))['Type of property']).toBeNull();
  });
});

describe('Add society form', () => {
  const filled = () => ({
    ...emptySociety(),
    ...building,
    societyName: 'Green Meadows CHS',
    phone: '033 2234 5678',
    email: 'Office@GreenMeadows.org',
    addressLine: '7 Lake Road, Opp. Park',
    city: 'Kolkata',
    state: 'West Bengal',
    pincode: '700091',
    lat: '22.5726',
    lng: '88.3639',
    repEmail: 'kiran@example.com',
    layoutPlan: { _id: 'plan1', name: 'plan.pdf' },
    photos: [{ _id: 'ph1', sig: 'a' }, { _id: 'ph2', sig: 'b' }],
    documents: [{ _id: 'doc1' }],
  });
  it('requires location, layout plan and a first admin', () => {
    const { errors, body } = societyPayload({ ...filled(), lat: '', lng: '', layoutPlan: null });
    expect(body).toBeNull();
    expect(errors.lat).toMatch(/location/);
    expect(errors.layoutPlan).toBe('Upload the sanctioned layout plan');
    expect(errors.repName).toBeDefined();
    expect(errors.repPhone).toBeDefined();
  });
  it('“Same as chief promoter” copies name + mobile into the first admin', () => {
    const { errors, body } = societyPayload({ ...filled(), sameAsPromoter: true });
    expect(errors).toEqual({});
    expect(body.representative).toEqual({ name: 'Kiran Joshi', phone: '9876543210', email: 'kiran@example.com' });
    expect(body.phone).toBe('3322345678');
    expect(body.email).toBe('office@greenmeadows.org');
    expect(body.layoutPlan).toBe('plan1');
    expect(body.photos).toEqual(['ph1', 'ph2']);
    expect(body.documents).toEqual(['doc1']);
    expect(body.location).toEqual({ lat: 22.5726, lng: 88.3639 });
    expect(body.propertyDetails.totalFloors).toBe(12);
    expect(body).not.toHaveProperty('submit');
  });
  it('society photos: at least 1, at most 4, no duplicates', () => {
    expect(societyPayload({ ...filled(), photos: [] }).errors.photos).toBe('Add at least one photo of the society');
    expect(societyPayload({ ...filled(), photos: [1, 2, 3, 4, 5].map((n) => ({ _id: `p${n}`, sig: `${n}` })) }).errors.photos).toMatch(/at most 4/);
    expect(societyPayload({ ...filled(), photos: [{ _id: 'a', sig: 'same' }, { _id: 'b', sig: 'same' }] }).errors.photos).toMatch(/twice/);
    expect(societyServerErrors({ code: 'VALIDATION_ERROR', status: 400, details: [{ path: ['photos'], message: 'Add at least one photo of the society' }] }).fields.photos).toMatch(/photo/);
  });
  it('server errors land on the fields on screen', () => {
    const err = { code: 'VALIDATION_ERROR', status: 400, details: [{ path: 'representative.phone', message: 'bad' }, { path: 'propertyDetails.totalFloors', message: 'floors' }] };
    expect(societyServerErrors(err).fields).toEqual({ repPhone: 'bad', totalFloors: 'floors' });
    expect(societyServerErrors(err, { sameAsPromoter: true }).fields.promoterPhone).toBe('bad');
    expect(societyServerErrors({ status: 400, message: 'Upload the layout plan separately from the other documents' }).fields.layoutPlan).toMatch(/separately/);
    expect(societyServerErrors({ status: 403, code: 'PERMISSION_DENIED', message: 'No access' }).general).toBe('No access');
  });
});
