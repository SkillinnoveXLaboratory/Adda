import { describe, expect, it } from 'vitest';
import { distanceNote, formatDistance, visitFieldFor, visitForm, visitPayload } from '../../src/lib/visits.js';

const good = () => ({ ...visitForm(), partnerId: 'p1', societyName: '  Reed Rose  ', address: 'FC Road', lat: '18.5204', lng: '73.8567', label: 'Reed Rose', dueDate: '2026-12-31', instructions: '' });
const saved = { _id: 'v1', partner: { _id: 'p1', name: 'Asha' }, societyName: 'Reed Rose', address: 'FC Road', location: { lat: 18.5204, lng: 73.8567, label: 'Reed Rose' }, dueDate: '2026-12-31', instructions: null };

describe('formatDistance / distanceNote', () => {
  it('metres under 1 km, km above', () => {
    expect(formatDistance(45.4)).toBe('45 m');
    expect(formatDistance(1234)).toBe('1.2 km');
    expect(formatDistance(25400)).toBe('25 km');
    expect(formatDistance(null)).toBe('');
  });
  it('flags visits more than 500 m from the plan', () => {
    expect(distanceNote({ distanceM: 300 })).toEqual({ far: false, text: '300 m from the planned spot', tone: 'success' });
    expect(distanceNote({ distanceM: 2400 }).far).toBe(true);
    expect(distanceNote({ distanceM: null })).toBeNull();
  });
});

describe('visitPayload (create)', () => {
  it('trims and drops empty optional fields', () => {
    const { errors, body } = visitPayload(good(), { today: '2026-12-25' });
    expect(errors).toEqual({});
    expect(body).toEqual({ partnerId: 'p1', societyName: 'Reed Rose', address: 'FC Road', location: { lat: 18.5204, lng: 73.8567, label: 'Reed Rose' }, dueDate: '2026-12-31' });
  });
  it('needs a partner and a society name', () => {
    const { errors, body } = visitPayload({ ...good(), partnerId: '', societyName: 'A' });
    expect(body).toBeNull();
    expect(errors.partnerId).toMatch(/partner/);
    expect(errors.societyName).toMatch(/at least 2/);
  });
  it('the planned spot is optional, but half a location is an error', () => {
    expect(visitPayload({ ...good(), lat: '', lng: '', label: '' }).body.location).toBeUndefined();
    expect(visitPayload({ ...good(), lng: '' }).errors.lng).toMatch(/Longitude/);
  });
  it('no due date in the past', () => {
    expect(visitPayload({ ...good(), dueDate: '2026-12-01' }, { today: '2026-12-25' }).errors.dueDate).toMatch(/past/);
  });
});

describe('visitPayload (edit)', () => {
  it('sends only what changed', () => {
    const f = { ...visitForm(saved), dueDate: '2027-01-05' };
    expect(visitPayload(f, { original: saved, today: '2026-12-25' }).body).toEqual({ dueDate: '2027-01-05' });
  });
  it('clearing a field sends null', () => {
    const f = { ...visitForm(saved), address: '', lat: '', lng: '', label: '' };
    expect(visitPayload(f, { original: saved }).body).toEqual({ address: null, location: null });
  });
  it('an old due date already saved is allowed to stay', () => {
    const old = { ...saved, dueDate: '2026-12-01' };
    expect(visitPayload({ ...visitForm(old), instructions: 'Ring twice' }, { original: old, today: '2026-12-25' }).body).toEqual({ instructions: 'Ring twice' });
  });
  it('nothing changed → form error', () => {
    expect(visitPayload(visitForm(saved), { original: saved }).errors.form).toBe('Nothing changed');
  });
});

it('maps server field paths', () => {
  expect(visitFieldFor('location.lat')).toBe('lat');
  expect(visitFieldFor('societyName')).toBe('societyName');
  expect(visitFieldFor('')).toBe('form');
});
