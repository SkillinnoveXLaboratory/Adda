---
name: society-payouts
description: Society payout account — the society's own Cashfree Easy Split vendor (PAN, signatory Aadhaar, bank, business details), entered by the Master Admin or a Partner; member dues / facility fees settle 100% to the society's bank with no NIVASA commission.
---

# Society payout account (Cashfree Easy Split)

## Rules
- **No commission.** `societySplits()` sends the full invoice / facility amount to `society.payments.linkedAccountId` when `settlementMode = cashfree_split`. Never add a NIVASA share to society payments.
- **Who does what**
  - `societies.view` — sees the KYC (masked) and the payout status.
  - `societies.manage` (owner or Partner) — uploads documents (`POST /platform/societies/uploads`, purpose `society_kyc`) and saves the KYC (`PUT /platform/societies/:id/payout-kyc`).
  - **Owner only** — `POST /platform/societies/:id/payout` creates / refreshes the Cashfree vendor. Sending money to a bank account stays owner-only, like vendor KYC approval (skills/platform-subadmins).
- **Data**: `Society.payoutKyc` (PAN / Aadhaar / account number encrypted with `encryptKyc`, `select: false`; last 4 kept for display) and `Society.payout` (same shape as the vendor payout). Responses never contain full numbers. Society lists / detail expose only `{ status }`.
- **Cashfree**: vendor id `ns<societyId>`, account type BUSINESS (or INDIVIDUAL), `business_type` = line of business (default "Real Estate, Housing, Rentals"). Only the PAN card file goes to Cashfree; Aadhaar stays with NIVASA. Shared sync code: `cashfreeSync()` (also used by vendors).
- **Switch-over**: while the account is pending the society keeps its old settlement route. When Cashfree says ACTIVE the server sets `payments = { onlineEnabled: true, settlementMode: cashfree_split, linkedAccountId: ns<id> }` and `payoutKyc.status = approved`. BLOCKED while in use → `onlineEnabled = false` (never a simulated success).
- Editing the KYC never re-sends to Cashfree by itself; the owner presses **Create / refresh**.

## Where
- Backend: `Backend/server.js` → "Society payout account" section (`societyPayoutKycBody`, `saveSocietyPayoutKyc`, `ensureSocietyPayout`, `cashfreeSync`).
- Master Admin: `Admin_Panel/src/components/SocietyPayoutCard.jsx` on the society page; helpers `src/lib/societyPayout.js` (+ `tests/unit/societyPayout.test.js`, `tests/e2e/society-payout.spec.js`).
- Partner app: `Adda_App/src/app/(partner)/partner/societies/[id].jsx` (card) and `societies/payout.jsx` (form); helpers `src/lib/societyPayout.js`.

## Checks
- `cd Adda_App && npm run payments-check` (API with the fake Cashfree gateway — `start-api.sh 3013 cf`): permissions, masking, keep-secrets edit, owner-only sync, ACTIVE → member payment split 100% to `ns<id>`, audit.
- `cd Admin_Panel && npx playwright test tests/e2e/society-payout.spec.js`.
- `cd Adda_App && node scripts/partner-audit.mjs` (society payout flow).
