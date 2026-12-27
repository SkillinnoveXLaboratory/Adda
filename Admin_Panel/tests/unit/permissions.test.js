import { describe, expect, it } from 'vitest';
import { allPermissions, canManageArea, canViewArea, isPlatformAdminUser, normalizePermissions, orderedPermissions, togglePermission, VIEW_ONLY_AREAS } from '../../src/lib/permissions.js';
import { areaForPath, PLATFORM_NAV, visibleSections } from '../../src/layout/nav.js';

const owner = { platformRole: 'super_admin' };
const sub = (platformPermissions) => ({ platformRole: 'sub_admin', platformPermissions });
const CATALOGUE = [
  { area: 'dashboard', viewOnly: true },
  { area: 'vendors' },
  { area: 'listings' },
  { area: 'audit', viewOnly: true },
];

describe('platform permissions', () => {
  it('only the owner and sub-admins may use Master Admin', () => {
    expect(isPlatformAdminUser(owner)).toBe(true);
    expect(isPlatformAdminUser(sub([]))).toBe(true);
    expect(isPlatformAdminUser({ platformRole: 'user' })).toBe(false);
    expect(isPlatformAdminUser(null)).toBe(false);
  });

  it('the owner can view and manage everything, including owner-only pages', () => {
    for (const area of ['vendors', 'settings', 'owner', 'self', 'dashboard']) {
      expect(canViewArea(owner, area)).toBe(true);
      expect(canManageArea(owner, area)).toBe(true);
    }
  });

  it('manage implies view; unknown and view-only manage keys are dropped', () => {
    expect(normalizePermissions(['listings.manage', 'bogus', 'x.y.z', 42, 'audit.manage', 'vendors.view', 'vendors.view']).sort()).toEqual(['listings.manage', 'listings.view', 'vendors.view']);
    expect(normalizePermissions(undefined)).toEqual([]);
  });

  it('a sub-admin sees only ticked areas and manages only with manage', () => {
    const u = sub(['vendors.view', 'listings.manage']);
    expect(canViewArea(u, 'vendors')).toBe(true);
    expect(canManageArea(u, 'vendors')).toBe(false);
    expect(canViewArea(u, 'listings')).toBe(true);
    expect(canManageArea(u, 'listings')).toBe(true);
    expect(canViewArea(u, 'settings')).toBe(false);
    expect(canViewArea(u, 'dashboard')).toBe(false);
    expect(canViewArea(u, 'owner')).toBe(false);
    expect(canViewArea(u, 'self')).toBe(true);
    expect(canManageArea(sub(['audit.view']), 'audit')).toBe(false);
    expect(canViewArea({ platformRole: 'user', platformPermissions: ['vendors.view'] }, 'vendors')).toBe(false);
  });

  it('sidebar keeps only the allowed items and drops empty sections', () => {
    const u = sub(['vendors.view', 'listings.manage']);
    const sections = visibleSections(PLATFORM_NAV, (a) => canViewArea(u, a));
    expect(sections.flatMap((s) => s.items.map((i) => i.label))).toEqual(['My earnings', 'Vendors', 'Listings moderation', 'My security']); // My earnings: every sub-admin's own wallet
    expect(sections.map((s) => s.title)).toEqual(['Partners', 'Vendors', 'Oversight', 'Configuration']);
    const all = visibleSections(PLATFORM_NAV, (a) => canViewArea(owner, a)).flatMap((s) => s.items);
    expect(all.map((i) => i.to)).toContain('/admin/subadmins');
    expect(PLATFORM_NAV.flatMap((s) => s.items).every((i) => i.area)).toBe(true);
  });

  it('maps URLs to their permission area', () => {
    expect(areaForPath('/admin')).toBe('dashboard');
    expect(areaForPath('/admin/vendors/abc')).toBe('vendors');
    expect(areaForPath('/admin/service-bookings')).toBe('service_bookings');
    expect(areaForPath('/admin/product-orders')).toBe('orders');
    expect(areaForPath('/admin/subadmins')).toBe('owner');
    expect(areaForPath('/admin/users')).toBe('accounts');
    expect(areaForPath('/admin/add-society/new')).toBe('onboarding');
    expect(areaForPath('/admin/partner-dashboard')).toBe('owner');
  });

  it('earnings is a view-only area with its own page and sidebar item', () => {
    expect(VIEW_ONLY_AREAS.has('earnings')).toBe(true);
    expect(VIEW_ONLY_AREAS.has('orders')).toBe(true);
    expect(canManageArea(sub(['orders.view', 'orders.manage']), 'orders')).toBe(false);
    expect(normalizePermissions(['earnings.manage'])).toEqual([]);
    expect(normalizePermissions(['earnings.view'])).toEqual(['earnings.view']);
    const u = sub(['earnings.view']);
    expect(canViewArea(u, 'earnings')).toBe(true);
    expect(canManageArea(u, 'earnings')).toBe(false);
    expect(canViewArea(sub(['service_bookings.view']), 'earnings')).toBe(false);
    expect(areaForPath('/admin/earnings')).toBe('earnings');
    const items = visibleSections(PLATFORM_NAV, (a) => canViewArea(u, a)).flatMap((s) => s.items);
    expect(items.map((i) => i.to)).toEqual(['/admin/my-earnings', '/admin/earnings', '/admin/security']);
    const vendorsNav = PLATFORM_NAV.find((s) => s.title === 'Vendors').items.map((i) => i.to);
    expect(vendorsNav).toEqual(['/admin/vendors', '/admin/service-bookings', '/admin/product-orders', '/admin/earnings']);
    expect(allPermissions([{ area: 'earnings', viewOnly: true }])).toEqual(['earnings.view']);
  });

  it('permission grid: Manage ticks View, unticking View unticks Manage', () => {
    let p = new Set();
    p = togglePermission(p, 'vendors', 'manage', true);
    expect([...p].sort()).toEqual(['vendors.manage', 'vendors.view']);
    p = togglePermission(p, 'vendors', 'manage', false);
    expect([...p]).toEqual(['vendors.view']);
    p = togglePermission(p, 'vendors', 'manage', true);
    p = togglePermission(p, 'vendors', 'view', false);
    expect(p.size).toBe(0);
  });

  it('select all / ordering follow the server catalogue', () => {
    expect(allPermissions(CATALOGUE)).toEqual(['dashboard.view', 'vendors.view', 'vendors.manage', 'listings.view', 'listings.manage', 'audit.view']);
    expect(orderedPermissions(new Set(['audit.view', 'listings.manage', 'listings.view']), CATALOGUE)).toEqual(['listings.view', 'listings.manage', 'audit.view']);
  });
});

describe('coupons are gone', () => {
  it('no Coupons page, route area or nav item remains', () => {
    const items = PLATFORM_NAV.flatMap((s) => s.items);
    expect(items.some((i) => i.area === 'coupons' || /coupon/i.test(i.to) || /coupon/i.test(i.label))).toBe(false);
    expect(areaForPath('/admin/coupons')).toBe('dashboard');
    expect(canViewArea(sub(['coupons.view', 'coupons.manage']), 'vendors')).toBe(false);
  });
});
