---
name: member-wallet
description: Use when touching the member wallet or the ₹50 joining bonus — crediting it on society approval, the "Congratulations" popup, "Use my wallet" on product orders and service bookings, refunds on cancel, settlement / earnings fields (walletPaise, platformOwesVendorPaise), or the per-society on/off switch in Master Admin. Backend /wallet*, /platform/societies/:id/joining-bonus; Adda_App Wallet screen + checkout; Admin_Panel Society detail + Earnings.
---

# Member wallet + ₹50 joining bonus

Contract: `docs/backend/API.md` → "Member wallet". Related: `vendor-marketplace`, `vendor-products`,
`cashfree-payments`, `payment-accounting-auditing`.

## Rules
1. **Who gets it**: a member account (never vendors, delivery partners, gatemen) gets ₹50 (`JOINING_BONUS_PAISE`)
   when a society approves its membership (pending → approved) and that society's `settings.joiningBonus` is on
   (default on). **Once per account, ever**: guarded by `joiningBonus.creditedAt: null` in the update and a unique
   partial index on `WalletEntry {user}` for `reason: joining_bonus`. Re-approval, another flat or another society
   adds nothing.
2. **Who pays**: NIVASA. The vendor's earnings never change. Settlement:
   `net = commission − discount − wallet` (may be negative), `vendorEarnings = amount − net`,
   `platformOwesVendor = max(0, −net)` (NIVASA pays that outside the app). Use `settle()` — never re-derive it.
   Cashfree split to the vendor = `min(vendorEarnings, amount paid online)`. Sub-admin shares only when net > 0.
3. **Where**: shop products and fixed-price services only (`WALLET_NOT_ALLOWED` on "price on request"). Never dues,
   invoices or facility bookings.
4. **Whole wallet at once**: `walletPaise = min(balance, payable)`; the rest **lapses**; the balance becomes 0 in
   one atomic `findOneAndUpdate({walletPaise > 0}, {$set: 0})`. Two purchases at once → one wins, the other gets
   409 `WALLET_EMPTY`. If creating the order/booking fails afterwards, give it back (`giveWalletBack`).
   Fully covered order → `cod`, payable 0, "Paid with wallet". Online with < ₹1 left → 400.
5. **Cancel / decline / auto-cancel** refunds everything taken (used + lapsed) exactly once (`walletRefundedAt`).
6. **History is append-only** (`WalletEntry`: joining_bonus, used, lapsed, refund) with `balanceAfterPaise`.
7. **Popup**: `/me` → `wallet.bonusToShow` until `POST /wallet/bonus-seen`. The app shows it on the member tabs
   (`JoiningBonusPopup`), never to vendors.
8. **Switch**: Master Admin → Societies → society → "New member wallet bonus" (`societies.manage`; view-only users see
   it disabled). Off stops new bonuses only; money already in wallets stays. Audited `society.joining_bonus`.
9. Members never see commission or vendor prices; vendors see "Member's wallet (paid by NIVASA)" and, when it
   happens, "NIVASA owes you".

## Checks
- `cd Adda_App && npm run wallet-check` (local API :3013): bonus once, switch off, popup flag, history, order +
  booking use, lapse, refunds, race, vendor 403, settlement + earnings, NIVASA owes vendor.
- `npm run payments-check` (fake Cashfree): online order with wallet → amount + split, refund gives the wallet back.
- App: `npx eslint src --max-warnings=0`, `npm run ui-lint`, `npm run ui-audit`.
