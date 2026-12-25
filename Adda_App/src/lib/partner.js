/**
 * Partner app (skills/partner-app): Master Admin sub-admins — called "Partners" — use the NIVASA app with exactly the
 * areas the platform owner ticked for them. Same permission keys as Master Admin (`<area>.view` / `<area>.manage`,
 * manage includes view). The server checks every request; the app only hides what they can't open.
 */

/** Does this permission list allow `level` ('view' | 'manage') on `area`? */
export function partnerCan(permissions, area, level = 'view') {
  const list = permissions || [];
  if (level === 'manage') return list.includes(`${area}.manage`);
  return list.includes(`${area}.view`) || list.includes(`${area}.manage`);
}

/**
 * Partner menu, in Master Admin order. `area` = permission area needed to see it (null = every partner).
 * `badge` = key of GET /platform/overview `counts` shown on the tile.
 */
export const PARTNER_SECTIONS = [
  {
    title: 'Overview',
    items: [
      { key: 'my-visits', area: null, label: 'My visits', icon: 'walk-outline', href: '/partner/visits', badge: 'myOpenVisits' },
      { key: 'dashboard', area: 'dashboard', label: 'Dashboard', icon: 'speedometer-outline', href: '/partner/dashboard' },
      { key: 'my-earnings', area: null, label: 'My earnings', icon: 'cash-outline', href: '/partner/my-earnings' },
      { key: 'security', area: null, label: 'My security', icon: 'lock-closed-outline', href: '/partner/security' },
    ],
  },
  {
    title: 'Societies',
    items: [
      { key: 'add-society', area: 'onboarding', label: 'Add society', icon: 'add-circle-outline', href: '/partner/add-society' },
      { key: 'partner-visits', area: 'visits', label: 'Partner visits', icon: 'map-outline', href: '/partner/partner-visits' },
      { key: 'applications', area: 'applications', label: 'Applications', icon: 'document-text-outline', href: '/partner/applications', badge: 'pendingRegistrations' },
      { key: 'societies', area: 'societies', label: 'Societies', icon: 'business-outline', href: '/partner/societies' },
    ],
  },
  {
    title: 'People',
    items: [
      { key: 'members', area: 'members', label: 'Members', icon: 'people-outline', href: '/partner/members', badge: 'pendingMembers' },
      { key: 'accounts', area: 'accounts', label: 'Accounts', icon: 'person-circle-outline', href: '/partner/accounts' },
      { key: 'vendors', area: 'vendors', label: 'Vendors', icon: 'id-card-outline', href: '/partner/vendors', badge: 'pendingKyc' },
      { key: 'service-bookings', area: 'service_bookings', label: 'Service bookings', icon: 'calendar-outline', href: '/partner/service-bookings' },
      { key: 'orders', area: 'orders', label: 'Product orders', icon: 'bag-handle-outline', href: '/partner/orders' },
      { key: 'earnings', area: 'earnings', label: 'Earnings', icon: 'wallet-outline', href: '/partner/earnings' },
    ],
  },
  {
    title: 'Oversight',
    items: [
      { key: 'listings', area: 'listings', label: 'Listings', icon: 'storefront-outline', href: '/partner/listings', badge: 'pendingListings' },
      { key: 'ads', area: 'ads', label: 'Ads (boosts)', icon: 'rocket-outline', href: '/partner/ads', badge: 'pendingAds' },
      { key: 'reports', area: 'reports', label: 'Reports', icon: 'flag-outline', href: '/partner/reports', badge: 'openReports' },
      { key: 'payments', area: 'payments', label: 'Payments', icon: 'card-outline', href: '/partner/payments' },
      { key: 'audit', area: 'audit', label: 'Audit log', icon: 'time-outline', href: '/partner/audit' },
    ],
  },
  {
    title: 'Configuration',
    items: [
      { key: 'categories', area: 'categories', label: 'Categories', icon: 'pricetags-outline', href: '/partner/categories' },
      { key: 'announcements', area: 'announcements', label: 'Notices', icon: 'megaphone-outline', href: '/partner/announcements' },
      { key: 'banners', area: 'banners', label: 'App banners', icon: 'images-outline', href: '/partner/banners' },
      { key: 'settings', area: 'settings', label: 'Settings', icon: 'options-outline', href: '/partner/settings' },
    ],
  },
];

/** Sections with only the items this partner may open (empty sections dropped). */
export const visiblePartnerSections = (canView) => PARTNER_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => !i.area || canView(i.area)) })).filter((s) => s.items.length > 0);

/** Message for a 403 from a platform route (permission changed by the owner meanwhile). */
export const NO_ACCESS = 'You don’t have permission for this. Ask the platform owner.';
