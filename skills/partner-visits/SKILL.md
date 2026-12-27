---
name: partner-visits
description: Use when touching Partner society visits — the app's My visits / Log a visit / Mark visited screens (current GPS location, outcome, note), Master Admin → Partner visits (assign a visit with society name, address and planned map spot; see every partner's reports), the Partner visits oversight screen in the app, or /platform/visits and /platform/my-visits routes.
---

# Partner visits (field visits to societies)

Contract: `docs/backend/API.md` → "Partner visits". Related: `skills/platform-subadmins` (area `visits`, Partner app),
`skills/location-maps` (GPS, distances).

## Rules
1. **Who:** every Partner (sub-admin) has **My visits** — no permission needed (`requirePartner`, owner → 403
   `SUB_ADMIN_ONLY`). Seeing everyone's visits = area **`visits`** ("Partner visits"): `visits.view` lists them,
   `visits.manage` assigns / edits / cancels. The owner always can.
2. **Assigned visit:** owner / manager enters society name (2–120), optional address, optional **planned spot**
   (lat/lng/label), optional due date (YYYY-MM-DD, India) and instructions, and picks an **active** partner.
   The partner sees it under My visits → **To visit** (home card + tile badge `myOpenVisits`).
3. **Mark visited:** the partner taps **Use my current location** (precise GPS through `expo-location` — never a
   searched address), picks the **outcome** (Interested / Not interested / Follow up later / Nobody available /
   Other) and writes a **note** (optional; required for Other; ≤ 1000). Saved: `visitLocation`, `accuracyM`,
   `visitedAt` (server time), outcome, note, and **`distanceM`** from the planned spot (haversine, metres). The app
   shows the distance before saving and flags > 500 m; saving is still allowed — the admin sees it. A fix older than
   5 minutes is taken again on save.
4. **Log a visit:** the partner records an unplanned visit (society name + optional address + the same report).
   `source: 'self'`, no planned spot, no distance.
5. **Integrity:** marking visited uses a status guard (`status: 'assigned'` in the update) → a double tap or a
   second phone gets 409 `VISIT_CLOSED`. A visited visit is never edited or cancelled. Cancel keeps the visit
   (`status: 'cancelled'`, reason, who, when); only visits still to do can be edited. A partner can only open / mark
   their own visits (others → 404). Every write is audited: `platform.visit_assigned|updated|cancelled|logged|completed`.
6. The GPS position is what the phone reports; the server can't prove it. Show accuracy and distance honestly; never
   claim a visit is "verified".

## UI
- **App (partner):** bottom tab **Visits** (Home · Visits · Dashboard · Earnings · Account); Home "Society visits"
  card (Log a visit / To visit (n)) + **My visits** tile; `/partner/visits` (To visit · Visited · Cancelled),
  `/partner/visit/new`, `/partner/visit/[id]` (plan + "Open the planned spot in maps" + report form → Mark
  visited); with `visits.view` the **Partner visits** tile → `/partner/partner-visits` (status / partner filters,
  "Where they were", cancel with manage) and `/partner/partner-visits/new` (assign; due date chips). Editing a
  visit: Master Admin only.
- **Master Admin → Partner dashboard** (`/admin/partner-dashboard`, owner only, sidebar → Partners, first item): period select (today / 7 / 30 / 90 days / all time / custom), metric cards (partners, visits today, visits in period, open + overdue, societies / vendors added, partner earnings), daily visits bar chart + outcomes doughnut, and the **All partners** table (every partner, all columns: today, visited, on-the-spot / assigned, open, overdue, cancelled, each outcome, interest %, > 500 m, avg distance, last visit, societies, vendors, earned, balance, last sign-in, joined) with search, status filter and sort. Table order starts Partner · Total leads · Confirmed · Registered · Interested, and every row has its own **Excel** report button. Reports are Excel workbooks (`lib/partnerReport.js` → `partnerWorkbook`, `write-excel-file` loaded only on click, data fetched fresh each time): **Today’s report**, **All-time report**, **Download this view**, or one partner (`&partner=<id>`). Tabs: **Summary** (period, numbers, “What the words mean”; one partner → partner card), **Partners** (all-partner report only: name, total leads, confirmed, registered, waiting, rejected, each result, …, total row), **Leads** (each visited society: result colour, note, address, lat/lng + Google Maps link, distance, how it started), **Registered societies** (status Confirmed / Waiting / Rejected, society + contact phone and email, address, map), **Planned visits**. Words: Lead = society visited; Registered = added with Add society; Confirmed = approved. Notes are always text cells (never formulas); number formats only on number cells. API `GET /platform/partner-insights`; checks in `subadmin-check` section 8 and `tests/e2e/partner-dashboard.spec.js`.
- **Master Admin → Partner visits** (`/admin/partner-visits`, sidebar under Partners): tabs with counts, partner
  filter, search; table Society · Partner · Status (due / overdue, assigned by / logged by partner) · Report
  (outcome, note, distance — amber when > 500 m); Details drawer with both map points (OpenStreetMap links),
  accuracy; Assign / Edit modal (partner, society, address, planned spot via `LocationFields`, due date,
  instructions); Cancel with optional reason.

## Checks
`cd Admin_Panel && API_BASE=http://127.0.0.1:3013 npm run subadmin-check` (section 7 + the area matrix + static
guard: `/my-visits*` must use `requirePartner`) · `npx vitest run tests/unit/visits.test.js` ·
`npx playwright test tests/e2e/partner-visits.spec.js` · `cd Adda_App && npm run partner-audit -- --widths=360,390`
(assign → home badge → open → locate → distance → outcome required → Mark visited → saved; Log a visit; oversight;
view-only partner: My visits yes, Partner visits "No access").
