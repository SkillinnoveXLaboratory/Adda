---
name: delivery-partners
description: Use when touching vendor delivery partners (delivery boys) — the vendor adding / editing them and their fee per delivery, assigning product orders, the delivery app screens, delivery status updates, the customer email code (OTP) that completes a delivery, the partner wallet and withdrawals the vendor pays by hand. Backend /vendor/delivery-*, /vendor/orders/:id/assign, /delivery/*; Adda_App (delivery) + vendor screens.
---

# Delivery partners

Contract: `docs/backend/API.md` → "Delivery partners". Related: `skills/vendor-products` (orders),
`skills/email-otp-auth` (codes, sign-in), `skills/subadmin-earnings` (same withdrawal pattern).

## Rules
1. **Account.** A vendor adds a partner: name, email, password (app strength rules), optional mobile, fee per delivery
   (₹, stored as paise). It is a normal app account with `accountType: 'delivery'` linked to that vendor
   (`delivery.vendor`, `delivery.feePaise`). Partners sign in in the app ("Delivery partner") and see only their own
   assigned orders. Disable → signed out everywhere, can't sign in, can't be assigned. Never members/vendors/admins.
2. **Assign.** Only the order's vendor, only `fulfilment: delivery`, only before delivered/cancelled; only their own
   active partners. The fee is **snapshotted** on the order (`delivery.feePaise`) at assignment; reassigning replaces
   it. While a partner is assigned the vendor can't mark the order delivered (409 `PARTNER_ASSIGNED`) — unassign first.
3. **Status by the partner:** packed → shipped ("Picked up") → out_for_delivery. Nothing before the vendor packs.
4. **Deliver = customer code.** `POST /delivery/orders/:id/otp` emails a 6-digit code to the customer's account email
   (resend with cooldown); `POST /delivery/orders/:id/deliver { challengeId, code }` verifies it and marks the order
   delivered (guarded update on status + partner). COD orders are settled exactly like the vendor's "delivered"
   (payment paid, cash, settlement + sub-admin share). Customer without email → 409 `CUSTOMER_NO_EMAIL` (vendor
   unassigns and delivers). The member and vendor are notified.
5. **Wallet** (derived, never stored): earned = Σ `delivery.feePaise` on delivered orders delivered by the partner;
   balance = earned − withdrawals paid; available = balance − the open request. One open request per partner.
6. **Withdrawals:** partner requests an amount ≤ available to UPI or bank (account number encrypted, last 4 shown);
   the request goes to **their vendor**, who pays outside NIVASA and marks it paid with the reference (required) or
   rejects with a reason. Decided once (guarded update). NIVASA never moves this money.

## Checks
`cd Adda_App && node scripts/otp-delivery-check.mjs http://localhost:3014` — vendor adds a partner (validation,
duplicate email 409), partner signs in, assign rules (pickup 409, other vendor's partner 404, member/partner can't
assign), vendor deliver blocked while assigned, partner status steps, OTP send/resend/wrong/verify, COD settled once,
wallet = fee, withdrawal (over available 400, second open 409), vendor marks paid with reference, wallet 0, other
vendor can't see or decide. UI: vendor Delivery partners screen, assign sheet on the order, partner list / order /
wallet screens at 360 / 412 px (`npm run ui-lint`).
