/**
 * Society property facts (PropertyDetails in docs/backend/API.md): building / plot, registration status, flats or plots,
 * buildings + floors (building only), chief promoter and an optional builder / developer.
 * Shared by Master Admin "Add society" and the SocialPanel public registration form (copy kept in sync:
 * SocialPanel/src/lib/propertyDetails.js). The server re-validates everything.
 */
import { isIndianMobile, normalizePhone } from './validation.js';

export const PROPERTY_TYPES = [
  { value: 'building', label: 'Building', hint: 'Flats in one or more buildings', icon: 'fa-regular fa-building' },
  { value: 'plot', label: 'Plot', hint: 'Plots in a layout (no buildings)', icon: 'fa-solid fa-vector-square' },
];
export const REGISTRATION_STATUSES = [
  { value: 'registered', label: 'Registered' },
  { value: 'unregistered', label: 'Unregistered' },
];

export const propertyTypeLabel = (v) => PROPERTY_TYPES.find((t) => t.value === v)?.label || null;
export const registrationStatusLabel = (v) => REGISTRATION_STATUSES.find((t) => t.value === v)?.label || null;
/** "#3" label: flats for a building, plots for a plot layout. */
export const unitsLabel = (type) => (type === 'plot' ? 'Total number of plots' : 'Total number of flats');
export const isBuilding = (type) => type !== 'plot';

/** Form fields (strings), kept flat so they work with drafts and `name`-based focus. */
export const EMPTY_PROPERTY = { propertyType: '', registrationStatus: '', totalUnits: '', totalBuildings: '', totalFloors: '', promoterName: '', promoterPhone: '', builderName: '', builderPhone: '' };

const wholeIn = (v, min, max) => /^\d+$/.test(String(v ?? '').trim()) && Number(v) >= min && Number(v) <= max;
const blank = (v) => !String(v ?? '').trim();

/** { field: message } for the property fields of `v` (same rules as the server). */
export function propertyErrors(v) {
  const e = {};
  if (!['building', 'plot'].includes(v.propertyType)) e.propertyType = 'Choose building or plot';
  if (!['registered', 'unregistered'].includes(v.registrationStatus)) e.registrationStatus = 'Choose registered or unregistered';
  const what = v.propertyType === 'plot' ? 'plots' : 'flats';
  if (blank(v.totalUnits)) e.totalUnits = `Enter the number of ${what}`;
  else if (!wholeIn(v.totalUnits, 1, 100000)) e.totalUnits = `Enter a whole number of ${what} (1–100000)`;
  if (v.propertyType !== 'plot') {
    if (blank(v.totalBuildings)) e.totalBuildings = 'Enter the number of buildings';
    else if (!wholeIn(v.totalBuildings, 1, 1000)) e.totalBuildings = 'Enter a whole number of buildings (1–1000)';
    if (blank(v.totalFloors)) e.totalFloors = 'Enter the number of floors';
    else if (!wholeIn(v.totalFloors, 1, 200)) e.totalFloors = 'Enter a whole number of floors (1–200)';
  }
  const pn = String(v.promoterName ?? '').trim();
  if (!pn) e.promoterName = 'Enter the chief promoter’s name';
  else if (pn.length < 2 || pn.length > 120) e.promoterName = 'Name must be 2–120 characters';
  if (blank(v.promoterPhone)) e.promoterPhone = 'Enter the chief promoter’s mobile number';
  else if (!isIndianMobile(v.promoterPhone)) e.promoterPhone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
  const bn = String(v.builderName ?? '').trim();
  if (bn.length > 160) e.builderName = 'Must be at most 160 characters';
  if (!blank(v.builderPhone) && !isIndianMobile(v.builderPhone)) e.builderPhone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
  else if (!blank(v.builderPhone) && !bn) e.builderName = 'Enter the builder / developer name';
  return e;
}

/** Request fields: { totalUnits, propertyDetails } (buildings / floors dropped for a plot; builder only when given). */
export function propertyPayload(v) {
  const building = v.propertyType !== 'plot';
  const builderName = String(v.builderName ?? '').trim();
  const builderPhone = normalizePhone(v.builderPhone);
  return {
    totalUnits: Number(String(v.totalUnits).trim()),
    propertyDetails: {
      propertyType: v.propertyType,
      registrationStatus: v.registrationStatus,
      ...(building ? { totalBuildings: Number(String(v.totalBuildings).trim()), totalFloors: Number(String(v.totalFloors).trim()) } : {}),
      chiefPromoter: { name: String(v.promoterName).trim(), phone: normalizePhone(v.promoterPhone) },
      ...(builderName || builderPhone ? { builder: { ...(builderName ? { name: builderName } : {}), ...(builderPhone ? { phone: builderPhone } : {}) } } : {}),
    },
  };
}

/** Server validation path → form field ('propertyDetails.chiefPromoter.phone' → 'promoterPhone'). null if not a property field. */
export function propertyFieldFromPath(path) {
  const p = Array.isArray(path) ? path.join('.') : String(path || '');
  const map = {
    totalUnits: 'totalUnits',
    'propertyDetails.propertyType': 'propertyType',
    'propertyDetails.registrationStatus': 'registrationStatus',
    'propertyDetails.totalBuildings': 'totalBuildings',
    'propertyDetails.totalFloors': 'totalFloors',
    'propertyDetails.chiefPromoter.name': 'promoterName',
    'propertyDetails.chiefPromoter.phone': 'promoterPhone',
    'propertyDetails.chiefPromoter': 'promoterName',
    'propertyDetails.builder.name': 'builderName',
    'propertyDetails.builder.phone': 'builderPhone',
    propertyDetails: 'propertyType',
  };
  return map[p] || null;
}

/**
 * Read-only rows [label, value] for a registration or society ({ totalUnits, propertyDetails }).
 * Missing facts (older records) show as null so the caller can print "—"; nothing is guessed.
 */
export function propertyRows(r, formatPhone = (p) => p) {
  const d = r?.propertyDetails || {};
  const building = d.propertyType !== 'plot';
  const builder = d.builder?.name || d.builder?.phone ? [d.builder?.name, d.builder?.phone && formatPhone(d.builder.phone)].filter(Boolean).join(' · ') : 'None';
  return [
    ['Type of property', propertyTypeLabel(d.propertyType)],
    ['Registration status', registrationStatusLabel(d.registrationStatus)],
    [d.propertyType ? unitsLabel(d.propertyType) : 'Total flats / plots', r?.totalUnits ? String(r.totalUnits) : null],
    ...(building ? [['Total buildings', d.totalBuildings ? String(d.totalBuildings) : null], ['Total floors', d.totalFloors ? String(d.totalFloors) : null]] : []),
    ['Chief promoter', d.chiefPromoter?.name || null],
    ['Chief promoter mobile', d.chiefPromoter?.phone ? formatPhone(d.chiefPromoter.phone) : null],
    ['Builder / developer', d.propertyType ? builder : null],
  ];
}

/** True when the record carries the property facts (registrations made before this form existed don't). */
export const hasPropertyDetails = (r) => Boolean(r?.propertyDetails?.propertyType);
