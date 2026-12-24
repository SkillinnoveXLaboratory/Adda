import { useState } from 'react';
import { usePartnerAction, useTextPrompt } from '../components/PartnerKit';
import { api } from './api';
import { formatDate, istDay, money, titleCase } from './format';
import { colors } from '../theme';

/**
 * Helpers for the Partner oversight screens (skills/partner-app): Service bookings, Product orders, Earnings, Listings,
 * Ads, Reports, Payments and Audit log. Wording mirrors Master Admin (Admin_Panel/src/pages/platform/*). Money is paise.
 */

/** "12.5%" — commission / discount rates as Master Admin shows them. */
export const formatPercent = (n) => `${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

/** "3 paid bookings" / "1 paid booking". */
export const plural = (n, one, many = `${one}s`) => `${Number(n || 0).toLocaleString('en-IN')} ${Number(n) === 1 ? one : many}`;

/** Money or a dash/placeholder when the amount is unknown (null / undefined). */
export const moneyOr = (paise, none = '—') => (paise === null || paise === undefined ? none : money(paise));

/**
 * NIVASA's net on paid bookings/orders (commission − discounts − wallets). Vendors collect the cash, so a positive net is
 * what the vendor owes NIVASA; a negative one is owed to the vendor. → { text, color, caption }.
 */
export function netOf(paise, oneVendor = false) {
  if (paise === null || paise === undefined) return { text: '—', color: colors.subtle, caption: '' };
  const n = Number(paise);
  return {
    text: `${n > 0 ? '+' : ''}${money(n)}`,
    color: n > 0 ? colors.green : n < 0 ? colors.danger : colors.muted,
    caption: n > 0 ? (oneVendor ? 'Vendor owes NIVASA' : 'Vendors owe NIVASA') : n < 0 ? (oneVendor ? 'NIVASA owes the vendor' : 'NIVASA owes vendors') : 'Nothing to settle',
  };
}

// ------------------------------------------------------------------ product orders
/** Order status → [label, badge tone]. Same wording as Master Admin → Product orders and the app's tracker. */
export const ORDER_STATUS = {
  awaiting_payment: ['Waiting for payment', 'warning'],
  placed: ['Placed', 'info'],
  confirmed: ['Confirmed', 'info'],
  packed: ['Packed', 'info'],
  shipped: ['Shipped', 'info'],
  out_for_delivery: ['Out for delivery', 'info'],
  ready_for_pickup: ['Ready for pickup', 'info'],
  delivered: ['Delivered', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
export const ORDER_PAYMENT_STATUS = { unpaid: ['Unpaid', 'warning'], paid: ['Paid', 'success'], refund_pending: ['Refund pending', 'info'], refunded: ['Refunded', 'neutral'] };
export const ORDER_METHOD = { cod: 'Cash on delivery', online: 'Online' };
/** A cancelled online order whose refund Cashfree hasn't confirmed yet (Retry refund, vendors.manage). */
export const canRetryRefund = (o) => o?.payment?.status === 'refund_pending' && (o.payment.method === 'online' || o.paymentMethod === 'online');

// ------------------------------------------------------------------ listings
export const LISTING_KINDS = [
  { value: 'property', label: 'Property', icon: 'home-outline' },
  { value: 'marketplace', label: 'Marketplace', icon: 'pricetag-outline' },
  { value: 'service', label: 'Services', icon: 'construct-outline' },
  { value: 'product', label: 'Products', icon: 'cube-outline' },
];
export const kindPlural = (kind) => ({ service: 'services', product: 'products' })[kind] || `${kind} listings`;
export const KIND_NOUN = { service: 'service', product: 'product' };
const PRICE_SUFFIX = { starting_from: 'from', per_hour: '/hour', per_visit: '/visit' };
/** Listing price as the owner set it (services can be "on request" or per hour / visit). Same as Master Admin. */
export function priceText(l, kind) {
  if (kind === 'service') {
    if (l.priceType === 'on_quote' || !(l.pricePaise > 0)) return 'On request';
    const p = money(l.pricePaise);
    return l.priceType === 'starting_from' ? `From ${p}` : PRICE_SUFFIX[l.priceType] ? `${p} ${PRICE_SUFFIX[l.priceType]}` : p;
  }
  return money(l.pricePaise);
}
/** Owner of a listing of any kind. */
export const listingOwner = (l) => l?.owner || l?.seller || l?.provider || l?.vendor;
/** One-line description of a listing (type, category, condition), like the Master Admin table. */
export function describeListing(l, kind) {
  if (kind === 'property') return `${titleCase(l.listingType || '')} · ${titleCase(l.propertyType || '')}${l.bedrooms ? ` · ${l.bedrooms} BHK` : ''}`;
  if (kind === 'service') return [l.category?.name, l.experienceYears ? `${l.experienceYears} yrs exp.` : null].filter(Boolean).join(' · ');
  if (kind === 'product') return [l.category?.name, l.unit, l.status === 'paused' ? 'Paused by vendor' : null].filter(Boolean).join(' · ');
  return titleCase(l.condition || '');
}
/** Moderation decisions → [button label, Button variant]. */
export const DECISION = { approved: ['Approve', 'brand'], rejected: ['Reject', 'danger'], removed: ['Remove', 'danger'] };
/** Decisions offered on a listing (none when view only). */
export const listingDecisions = (l, manage) => (manage ? ['approved', 'rejected', 'removed'] : []).filter((d) => d !== l.moderationStatus && !(d === 'rejected' && l.moderationStatus === 'removed'));

// ------------------------------------------------------------------ ads
export const AD_KIND = { property: 'Property', service: 'Service' };
export const AD_STATUS_TONE = { pending: 'warning', active: 'success', expired: 'neutral', rejected: 'danger', cancelled: 'neutral' };
export const adWhere = (a) => [a?.area, a?.city].filter(Boolean).join(', ');
export const KYC_LABEL = { not_submitted: 'KYC not submitted', pending: 'KYC submitted', approved: 'KYC approved', rejected: 'KYC rejected' };

// ------------------------------------------------------------------ payments
const PAYMENT_METHODS = { cash: 'Cash', bank_transfer: 'Bank transfer', cheque: 'Cheque', upi_direct: 'UPI (direct)', gateway: 'Online (gateway)' };
const PROVIDER_NAMES = { cashfree: 'Cashfree', razorpay: 'Razorpay', manual: 'Manual' };
export const providerName = (provider) => (provider ? PROVIDER_NAMES[provider] || provider.charAt(0).toUpperCase() + provider.slice(1) : null);
/** "Online (Cashfree)" for gateway payments, else the offline method label (same as Master Admin). */
export function paymentMethodLabel(p) {
  if (!p?.method) return '—';
  if (p.method === 'gateway') return providerName(p.provider) && p.provider !== 'manual' ? `Online (${providerName(p.provider)})` : PAYMENT_METHODS.gateway;
  return PAYMENT_METHODS[p.method] || String(p.method).replace(/_/g, ' ');
}

// ------------------------------------------------------------------ earnings periods (India calendar days; `to` inclusive)
export const PERIODS = [
  { value: 'month', label: 'This month' },
  { value: '3m', label: 'Last 3 months' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom' },
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s) => DAY.test(String(s || '')) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** { from, to } for a period key (same rules as Master Admin → Earnings). */
export function periodRange(key, { from, to } = {}, today = istDay()) {
  const [y, m] = today.split('-').map(Number);
  if (key === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (key === '3m') return { from: new Date(Date.UTC(y, m - 1 - 2, 1)).toISOString().slice(0, 10), to: today };
  if (key === 'year') return { from: `${y}-01-01`, to: today };
  if (key === 'custom') return { from: from || undefined, to: to || undefined };
  return {};
}
export function rangeError(from, to) {
  if (from && !isDay(from)) return 'Enter a valid “From” date (YYYY-MM-DD)';
  if (to && !isDay(to)) return 'Enter a valid “To” date (YYYY-MM-DD)';
  if (from && to && from > to) return '“From” must be on or before “To”';
  if (to && to > istDay()) return '“To” can’t be in the future';
  return null;
}
/** "2026-11" → "Nov 2026". */
export function monthLabel(ym) {
  if (!/^\d{4}-\d{2}$/.test(ym || '')) return ym || '—';
  const [y, m] = ym.split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}
export const vendorLabel = (v) => v?.businessName || v?.name || 'Unnamed vendor';

// ------------------------------------------------------------------ audit
export const PLATFORM_AUDIT_ACTIONS = ['registration', 'society', 'platform', 'user', 'staff', 'auth', 'invoice', 'payment', 'membership'];

// ------------------------------------------------------------------ list → detail hand-off
/**
 * Some Master Admin drawers (product orders, listings) show the row from the list: there is no GET-one route for them.
 * The list screen remembers the rows it loaded; the detail screen reads the row from here (opened directly → not found).
 */
const remembered = new Map();
export function rememberItems(area, items) {
  for (const it of items || []) if (it?._id) remembered.set(`${area}:${it._id}`, it);
}
export const recallItem = (area, id) => remembered.get(`${area}:${id}`) || null;
export const updateRemembered = (area, item) => item?._id && remembered.set(`${area}:${item._id}`, { ...(remembered.get(`${area}:${item._id}`) || {}), ...item });

/** A detail screen changed something: the list reloads when it regains focus (markStale on write, takeStale on focus). */
const stale = new Set();
export const markStale = (area) => stale.add(area);
export const takeStale = (area) => stale.delete(area);

/**
 * Approve / reject / remove with an optional note to the owner (same as Master Admin's dialog).
 * Returns { start(listing, decision), busyId, sheet }.
 */
export function useModerate(kind, onDone) {
  const [ask, sheet] = useTextPrompt();
  const [busyId, setBusyId] = useState(null);
  const [run] = usePartnerAction((l, decision, note) => api(`/platform/listings/${kind}/${l._id}/moderate`, { method: 'POST', body: { decision, ...(note ? { note } : {}) } }), {
    success: (r) => `Listing ${r?.moderationStatus || 'updated'}`,
    onDone,
  });
  const start = async (l, decision) => {
    const owner = kind === 'marketplace' ? 'seller' : 'vendor';
    const note = await ask({ title: `${DECISION[decision][0]} ${KIND_NOUN[kind] || 'listing'}`, message: `“${l.title}” will be ${decision}. The ${owner} is notified.`, label: kind === 'marketplace' ? 'Note to the seller (optional)' : 'Note to the vendor (optional)', min: 0, confirmText: DECISION[decision][0], destructive: decision !== 'approved' });
    if (note === null) return undefined;
    setBusyId(`${l._id}:${decision}`);
    try {
      return await run(l, decision, note);
    } finally {
      setBusyId(null);
    }
  };
  return { start, busyId, sheet };
}

/**
 * Approve / reject a vendor's boost request (POST /platform/ads/:id/review, ads.manage) with Master Admin's dialog wording:
 * a note to the vendor (required when rejecting). Returns { start(ad, decision), busyId, sheet }.
 */
export function useAdDecision(onDone) {
  const [ask, sheet] = useTextPrompt();
  const [busyId, setBusyId] = useState(null);
  const [run] = usePartnerAction((ad, decision, note) => api(`/platform/ads/${ad._id}/review`, { method: 'POST', body: { decision, ...(note ? { note } : {}) } }), {
    success: (r) => (r?.status === 'active' ? `Ad approved — sponsored in ${r.city} until ${formatDate(r.endsAt)}` : 'Ad rejected. The vendor was told why.'),
    onDone,
  });
  const start = async (ad, decision) => {
    const approving = decision === 'approved';
    const days = plural(ad.days, 'day');
    const note = await ask({
      title: approving ? 'Approve ad' : 'Reject ad',
      message: approving ? `“${ad.listingTitle}” is shown first and marked Sponsored in ${adWhere(ad)} for ${days}, starting now. The vendor is notified.` : 'The vendor is told why and can request a new boost.',
      label: approving ? 'Note to the vendor (optional)' : 'Why is it rejected? (sent to the vendor)',
      placeholder: approving ? 'e.g. Looks good' : 'e.g. Photos don’t match the listing',
      min: approving ? 0 : 3,
      confirmText: approving ? 'Approve ad' : 'Reject ad',
      destructive: !approving,
    });
    if (note === null) return undefined;
    setBusyId(`${ad._id}:${decision}`);
    try {
      return await run(ad, decision, note);
    } finally {
      setBusyId(null);
    }
  };
  return { start, busyId, sheet };
}
