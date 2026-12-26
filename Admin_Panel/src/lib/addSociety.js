/**
 * Master Admin / Partner "Add society" (permission onboarding.manage): POST /platform/society-registrations.
 * The application always waits for approval; a Partner can't approve one they added (403 OWN_APPLICATION).
 * Property facts come from lib/propertyDetails.js (same rules as the public registration form).
 */
import { contactPhoneRule, emailRule, maxLen, minLen, normalizePhone, phoneRule, pinRule, req, runRules } from './validation.js';
import { EMPTY_PROPERTY, propertyErrors, propertyFieldFromPath, propertyPayload } from './propertyDetails.js';
import { locationPayload } from './vendorOnboarding.js';

export const emptySociety = () => ({
  societyName: '',
  phone: '',
  email: '',
  ...EMPTY_PROPERTY,
  addressLine: '',
  area: '',
  city: '',
  state: '',
  pincode: '',
  lat: '',
  lng: '',
  label: '',
  sameAsPromoter: false,
  repName: '',
  repDesignation: '',
  repPhone: '',
  repEmail: '',
  layoutPlan: null, // UploadTile value { _id, name, mimeType, … }
  photos: [], // society photos: UploadTile values, 1 to SOCIETY_PHOTOS_MAX
  documents: [], // FileUploader list [{ _id, originalName, size, mimeType }]
});

const RULES = {
  societyName: [req('Enter the society name'), minLen(3, 'Society name is 3–160 characters'), maxLen(160, 'Society name is 3–160 characters')],
  phone: [req('Enter the society contact number'), contactPhoneRule()],
  email: [req('Enter the society email address'), emailRule(), maxLen(200)],
  addressLine: [req('Enter the street address'), minLen(5, 'Address must be at least 5 characters'), maxLen(300)],
  area: [maxLen(120)],
  city: [req('Enter the city'), minLen(2), maxLen(80)],
  state: [req('Choose the state')],
  pincode: [req('Enter the PIN code'), pinRule()],
  repDesignation: [maxLen(80)],
  repEmail: [req('Enter the first admin’s email'), emailRule(), maxLen(200)],
};

/** Society photos in "Add society": at least one, at most four (images only). */
export const SOCIETY_PHOTOS_MAX = 4;

/** First admin name / mobile: the chief promoter's when "Same as chief promoter" is ticked. */
export const representativeOf = (v) => (v.sameAsPromoter ? { name: v.promoterName, phone: v.promoterPhone } : { name: v.repName, phone: v.repPhone });

/** Whole form → { errors, body } (body null while anything is invalid). Error keys are the form field names. */
export function societyPayload(v) {
  const errors = { ...runRules(v, RULES), ...propertyErrors(v) };
  const rep = representativeOf(v);
  if (!v.sameAsPromoter) {
    const name = String(rep.name ?? '').trim();
    if (!name) errors.repName = 'Enter the first admin’s full name';
    else if (name.length < 2 || name.length > 120) errors.repName = 'Name must be 2–120 characters';
    const ph = runRules({ repPhone: rep.phone }, { repPhone: [req('Enter the first admin’s mobile number'), phoneRule()] });
    Object.assign(errors, ph);
  }
  const loc = locationPayload(v);
  Object.assign(errors, loc.errors);
  if (!loc.location && !loc.errors.lat && !loc.errors.lng) errors.lat = 'Set the society location: search the address, use your location or type the coordinates';
  if (!v.layoutPlan?._id) errors.layoutPlan = 'Upload the sanctioned layout plan';
  const photos = (v.photos || []).filter((x) => x?._id);
  if (!photos.length) errors.photos = 'Add at least one photo of the society';
  else if (photos.length > SOCIETY_PHOTOS_MAX) errors.photos = `Add at most ${SOCIETY_PHOTOS_MAX} society photos`;
  else if (new Set(photos.map((x) => x.sig || x._id)).size !== photos.length) errors.photos = 'The same photo was added twice — choose different photos';
  if (Object.keys(errors).length) return { errors, body: null };
  const body = {
    societyName: String(v.societyName).trim(),
    addressLine: String(v.addressLine).trim(),
    ...(String(v.area).trim() ? { area: String(v.area).trim() } : {}),
    city: String(v.city).trim(),
    state: v.state,
    pincode: String(v.pincode).trim(),
    phone: normalizePhone(v.phone),
    email: String(v.email).trim().toLowerCase(),
    ...propertyPayload(v),
    layoutPlan: v.layoutPlan._id,
    photos: photos.map((x) => x._id),
    location: loc.location,
    representative: {
      name: String(rep.name).trim(),
      ...(String(v.repDesignation).trim() ? { designation: String(v.repDesignation).trim() } : {}),
      phone: normalizePhone(rep.phone),
      email: String(v.repEmail).trim().toLowerCase(),
    },
    documents: (v.documents || []).map((d) => d._id),
  };
  return { errors, body };
}

/** Server validation path → form field. */
export function fieldFromServerPath(path) {
  const p = Array.isArray(path) ? path.join('.') : String(path || '');
  const prop = propertyFieldFromPath(p);
  if (prop) return prop;
  const map = { 'representative.name': 'repName', 'representative.phone': 'repPhone', 'representative.email': 'repEmail', 'representative.designation': 'repDesignation', representative: 'repName', location: 'lat', 'location.lat': 'lat', 'location.lng': 'lng', 'location.label': 'label', layoutPlan: 'layoutPlan', documents: 'documents', photos: 'photos' };
  if (map[p]) return map[p];
  const head = p.split('.')[0];
  return Object.prototype.hasOwnProperty.call(emptySociety(), head) ? head : null;
}

/**
 * ApiError → { fields, general }. With "Same as chief promoter" on, representative name / phone errors point at the
 * promoter fields (the ones on screen).
 */
export function societyServerErrors(err, { sameAsPromoter = false } = {}) {
  const fields = {};
  if (!err) return { fields, general: null };
  if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details) && err.details.length) {
    for (const d of err.details) {
      let f = fieldFromServerPath(d.path);
      if (sameAsPromoter && f === 'repName') f = 'promoterName';
      if (sameAsPromoter && f === 'repPhone') f = 'promoterPhone';
      if (f && !fields[f]) fields[f] = d.message;
    }
  } else if (err.status === 400 && /layout plan/i.test(String(err.message || ''))) fields.layoutPlan = err.message;
  if (!fields.photos && Array.isArray(err.details)) {
    const ph = err.details.find((d) => String(Array.isArray(d.path) ? d.path[0] : d.path || '').startsWith('photos'));
    if (ph) fields.photos = ph.message;
  }
  if (Object.keys(fields).length) return { fields, general: null };
  return { fields, general: err.message || 'Something went wrong. Please try again.' };
}

