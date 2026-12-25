/**
 * Partner visits (skills/partner-visits): pure helpers shared by My visits, the visit report form and Partner visits.
 * The server checks the same rules (POST /platform/my-visits, /my-visits/:id/visit).
 */

export const OUTCOMES = [
  { value: 'interested', label: 'Interested', tone: 'success', icon: 'thumbs-up-outline' },
  { value: 'not_interested', label: 'Not interested', tone: 'danger', icon: 'thumbs-down-outline' },
  { value: 'follow_up', label: 'Follow up later', tone: 'warning', icon: 'time-outline' },
  { value: 'not_available', label: 'Nobody available', tone: 'neutral', icon: 'person-remove-outline' },
  { value: 'other', label: 'Other', tone: 'info', icon: 'ellipsis-horizontal-circle-outline' },
];
export const outcomeOf = (v) => OUTCOMES.find((o) => o.value === v) || null;

/** More than this many metres from the planned spot is flagged (to the partner before saving, and to the admin). */
export const FAR_M = 500;
/** A GPS fix older than this is taken again before saving. */
export const STALE_MS = 5 * 60 * 1000;

/** Great-circle distance in metres (same formula as the server). */
export function distanceM(a, b) {
  if (!a || !b) return null;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** "45 m" / "1.2 km". */
export function formatDistance(m) {
  if (m === null || m === undefined || !Number.isFinite(Number(m))) return '';
  const n = Math.round(Number(m));
  return n < 1000 ? `${n} m` : `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} km`;
}

/** Report form → { errors, body } for POST …/visit (and, with `societyName`, POST /my-visits). */
export function visitReportPayload({ fix, outcome, note, societyName, address }, { own = false } = {}) {
  const errors = {};
  const name = String(societyName || '').trim();
  const text = String(note || '').trim();
  if (own && name.length < 2) errors.societyName = 'Enter the society name (at least 2 characters)';
  if (own && name.length > 120) errors.societyName = 'Keep the society name under 120 characters';
  if (own && String(address || '').trim().length > 300) errors.address = 'Keep the address under 300 characters';
  if (!fix) errors.location = 'Tap “Use my current location” — the visit is saved with where you are';
  if (!outcome) errors.outcome = 'Choose what happened';
  if (outcome === 'other' && !text) errors.note = 'Write a short note about what happened';
  if (text.length > 1000) errors.note = 'Keep the note under 1000 characters';
  if (Object.keys(errors).length) return { errors, body: null };
  const body = {
    location: { lat: fix.lat, lng: fix.lng, ...(fix.label ? { label: String(fix.label).slice(0, 200) } : {}) },
    ...(fix.accuracyM !== undefined ? { accuracyM: fix.accuracyM } : {}),
    outcome,
    ...(text ? { note: text } : {}),
  };
  if (own) {
    body.societyName = name;
    if (String(address || '').trim()) body.address = String(address).trim();
  }
  return { errors, body };
}

/** Due date line: "Visit by 31 Dec" / "Overdue · 20 Dec" (dates are YYYY-MM-DD, India). */
export function dueLine(dueDate, today, fmt = (d) => d) {
  if (!dueDate) return null;
  return dueDate < today ? { text: `Overdue · ${fmt(dueDate)}`, overdue: true } : { text: `Visit by ${fmt(dueDate)}`, overdue: false };
}

/** OpenStreetMap link at a point (opens the browser / maps app). */
export const mapUrl = (loc) => `https://www.openstreetmap.org/?mlat=${Number(loc.lat).toFixed(6)}&mlon=${Number(loc.lng).toFixed(6)}#map=17/${Number(loc.lat).toFixed(6)}/${Number(loc.lng).toFixed(6)}`;

/** API error → { fields, general } for the report forms (location.* → location). */
export function visitServerErrors(err) {
  const fields = {};
  for (const d of err?.details || []) {
    const p = String(d.path || '');
    const key = p.startsWith('location') ? 'location' : ['note', 'outcome', 'societyName', 'address', 'accuracyM'].includes(p) ? (p === 'accuracyM' ? 'location' : p) : null;
    if (key && !fields[key]) fields[key] = d.message;
  }
  return { fields, general: Object.keys(fields).length ? null : err?.message || 'Could not save the visit. Try again.' };
}
