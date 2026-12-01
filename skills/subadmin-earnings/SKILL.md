---
name: subadmin-earnings
description: Use when touching the sub-admin share of NIVASA's commission — the owner-set share per vendor, the share stored on each payment, the sub-admin wallet ("My earnings"), withdrawal requests and the owner's "Sub-admin payouts" page — or the rule that only the owner sets vendor rates, approves KYC and runs Cashfree. Backend /platform/my-earnings*, /platform/subadmin-payouts*, /platform/vendors/:id/subadmin-share; Admin_Panel MyEarnings, SubAdminPayouts, VendorDetail, VendorNew.
---

# Sub-admin earnings (share of NIVASA's net)

Contract: `docs/backend/API.md` → "Sub-admin earnings". Related: `skills/platform-subadmins` (permissions),
`skills/admin-vendor-onboarding` (Add vendor), `skills/vendor-marketplace` (pricing), `skills/payment-accounting-auditing`.

## Rules
1. **Who does what.** Sub-admins (with `vendors.manage`) add vendors and type in KYC (it stays *pending*).
   **Owner only** (server 403 `OWNER_ONLY`, panel hides the controls): vendor commission + member discount, KYC
   approval (it creates the Cashfree account), Cashfree create/refresh/details, the sub-admin share, paying withdrawals.
2. **The share.** On a vendor added by a sub-admin, the owner sets `sharePercent` (0–100, 2 dp, stored as bps on
   `VendorProfile.subAdminShareBps`). It is a share of **NIVASA's net** = commission − member discount, paid by NIVASA.
   ₹1,000 job · 20% commission (₹200) · 50% discount (₹100) → net ₹100 → share 50% → sub-admin ₹50, NIVASA ₹50.
   The vendor's earnings and the member's price never change. The box shows only when `addedBy.role === 'sub_admin'`.
3. **Snapshot.** `subAdminShareFor()` runs at every place a payment becomes `paid` (booking cash mark-paid, booking
   online, order online, order COD on delivery) and stores `payment.subAdmin / subAdminShareBps / subAdminSharePaise`
   next to the settlement. A later share change never rewrites history. A refund (payment no longer `paid`) drops it.
   Members and vendors never see these fields.
4. **Wallet** (derived, never stored): earned = Σ share on paid payments; balance = earned − withdrawals paid;
   available = balance − the open request. One open request per sub-admin (unique partial index → 409 `WITHDRAWAL_OPEN`).
5. **Withdrawals** — no Cashfree, no KYC for sub-admins. The sub-admin asks for an amount ≤ available to UPI or a
   bank account (number encrypted with the KYC key; only the owner sees it in full while the request is open). The owner
   pays from their bank/UPI, then **marks paid with the UTR** (required) or rejects with a reason. Decided once
   (guarded update, 409 after). Every step is audited (`platform.subadmin_withdrawal_requested`,
   `platform.subadmin_payout_paid|rejected`, `platform.vendor_subadmin_share`).

## Checks (local API only — never Atlas)
- `cd Adda_App && node scripts/vendor-check.mjs http://localhost:3013` → "sub-admin earnings" section: sub-admin adds
  a vendor (rates → 403), vendor signs in with email, owner approves + sets 20/50 + share 50%, member books ₹1,000 with
  discount, ₹900 paid → wallet +₹50; share change keeps ₹50; withdrawal validation, 409 second request, owner sees the
  full account number, mark paid needs the UTR, decided twice → 409, wallet 0, audit written.
- `cd Admin_Panel && npm run subadmin-check` → owner-only routes (pricing, payout, payout-details, subadmin-share,
  subadmin-payouts) and `requireSubAdmin` on `/my-earnings*` (static scan + live 403s).
- `cd Admin_Panel && npx vitest run tests/unit/subadminEarnings.test.js tests/unit/vendorNew.test.jsx`.
- Manual: Vendor page (owner) share box + example at 390 / 1440 px; sub-admin sidebar shows **My earnings**, not
  Sub-admin payouts; withdraw modal errors in place; owner Pay modal copies account / IFSC / amount.
