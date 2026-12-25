/**
 * Partner visits (skills/partner-visits): pure helpers for Master Admin → Partner visits. The server checks the same
 * rules (POST / PATCH /platform/visits); these only give errors in place before sending.
 */
import { locationPayload } from './vendorOnboarding.js';

export const VISIT_TABS = [
  { value: '', label: 'All' },
  { value: 'assigned', label: 'To visit' },
  { value: 'visited', label: 'Visited' },
  { value: 'cancelled', label: 'Cancelled' },
];

export const OUTCOME_TONE = { interested: 'success', not_interested: 'danger', follow_up: 'warning', not_available: 'neutral', other: 'info' };

const blank = (v) => v === undefined || v === null || String(v).trim() === '';

/** "45 m" / "1.2 km" from metres; null → ''. */
export function formatDistance(m) {
  if (m === null || m === undefined || !Number.isFinite(Number(m))) return '';
  const n = Math.round(Number(m));
  return n < 1000 ? `${n} m` : `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} km`;
}

/** Plain-language check of where the partner stood vs the planned spot. Far = more than 500 m away. */
export function distanceNote(visit) {
  if (visit?.distanceM === null || visit?.distanceM === undefined) return null;
  const far = visit.distanceM > 500;
  return { far, text: `${formatDistance(visit.distanceM)} from the planned spot`, tone: far ? 'warning' : 'success' };
}

/** Empty form for "Assign a visit" (or the values of a visit being edited). */
export function visitForm(v) {
  return {
    partnerId: v?.partner?._id || '',
    societyName: v?.societyName || '',
    address: v?.address || '',
    lat: v?.location ? String(v.location.lat) : '',
    lng: v?.location ? String(v.location.lng) : '',
    label: v?.location?.label || '',
    dueDate: v?.dueDate || '',
    instructions: v?.instructions || '',
  };
}

/**
 * Form → { errors, body }. Create: every given field. Edit (`original` given): only what changed, with null to
 * clear an optional field. `today` = YYYY-MM-DD (India) — a new due date can't be in the past.
 */
export function visitPayload(f, { original, today } = {}) {
  const errors = {};
  const name = String(f.societyName || '').trim();
  if (!f.partnerId) errors.partnerId = 'Choose the partner who should visit';
  if (name.length < 2) errors.societyName = 'Enter the society name (at least 2 characters)';
  else if (name.length > 120) errors.societyName = 'Keep the society name under 120 characters';
  if (String(f.address || '').trim().length > 300) errors.address = 'Keep the address under 300 characters';
  if (String(f.instructions || '').trim().length > 500) errors.instructions = 'Keep the instructions under 500 characters';
  if (!blank(f.dueDate)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.dueDate)) errors.dueDate = 'Pick a date';
    else if (today && f.dueDate < today && f.dueDate !== original?.dueDate) errors.dueDate = 'The due date can’t be in the past';
  }
  const loc = locationPayload({ lat: f.lat, lng: f.lng, label: f.label });
  Object.assign(errors, loc.errors);
  if (Object.keys(errors).length) return { errors, body: null };

  const next = {
    partnerId: f.partnerId,
    societyName: name,
    address: String(f.address || '').trim() || null,
    location: loc.location || null,
    dueDate: f.dueDate || null,
    instructions: String(f.instructions || '').trim() || null,
  };
  if (!original) {
    const body = {};
    for (const [k, v] of Object.entries(next)) if (v !== null) body[k] = v;
    return { errors, body };
  }
  const before = visitForm(original);
  const was = locationPayload({ lat: before.lat, lng: before.lng, label: before.label }).location || null;
  const body = {};
  if (next.partnerId !== before.partnerId) body.partnerId = next.partnerId;
  if (next.societyName !== before.societyName) body.societyName = next.societyName;
  for (const k of ['address', 'dueDate', 'instructions']) if ((next[k] || '') !== (before[k] || '')) body[k] = next[k];
  if (JSON.stringify(next.location) !== JSON.stringify(was)) body.location = next.location;
  if (!Object.keys(body).length) return { errors: { form: 'Nothing changed' }, body: null };
  return { errors, body };
}

/** Server field path → form field (location.* → lat). */
export function visitFieldFor(path) {
  const p = String(path || '');
  if (p.startsWith('location')) return 'lat';
  return p || 'form';
}
