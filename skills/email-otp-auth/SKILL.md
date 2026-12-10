---
name: email-otp-auth
description: Use when touching app sign-in for members, vendors, gatemen or delivery partners — the email code (OTP) step after the password, resend, forgot password by email code, the mail test outbox, or the app's login / forgot-password / OTP screens. Backend /auth/login/*, /auth/password/forgot*; Adda_App (auth) screens + context/auth.jsx.
---

# Email OTP sign-in and forgot password

Contract: `docs/backend/API.md` → "Auth". Related: `skills/authentication-authorization`, `skills/delivery-partners`.

## Rules
1. **Second step after the password.** Whenever email is set up (`RESEND_API_KEY` + `RESEND_FROM_EMAIL`, or SMTP `SMTP_HOST` + `MAIL_FROM`) — default ON; `LOGIN_EMAIL_OTP=false` turns it off — a correct
   email + password for an app account (member, vendor, gateman, delivery partner) does **not** create a session: it
   answers `202 { otpRequired, challengeId, email (masked), expiresInSeconds, resendInSeconds }` and emails a 6-digit
   code. `POST /auth/login/verify { challengeId, code }` creates the session (same body as a normal sign-in);
   `POST /auth/login/resend { challengeId }` sends a new code (cooldown, max 6/hour) and returns a new challenge.
   Wrong code → `OTP_INCORRECT` with attempts left; 5 wrong → `OTP_LOCKED`; expired (10 min) → `OTP_EXPIRED`; used →
   `OTP_INVALID`. Codes are stored only as HMAC hashes and consumed atomically. Account checks (disabled, gate staff
   still active, account type) run again at verify. In production `LOGIN_EMAIL_OTP=true` without email refuses to start; no email and no flag → no code step (can't send one).
   Accounts with no email can't get a code → 403 `EMAIL_REQUIRED` (society office / Master Admin adds one).
2. **Forgot password** (app accounts only, never Master Admin): `POST /auth/password/forgot { email }` always answers
   the same 200 `{ challengeId, … }` whether or not the account exists (no account discovery); a code is mailed only to
   real app accounts. Three app steps: email → `POST /auth/password/verify-otp { challengeId, code }` (only a right code returns a one-time `resetToken`, 15 min) → new-password screen → `POST /auth/password/reset-otp { resetToken, password }` sets the password (strength
   rules), clears lockout and signs out every session.
3. **No Google / social sign-in.** It was built and then removed at the owner's request (2026-12-09): sign-in is
   email + password + emailed code only. Don't add it back without being asked.
4. Never reveal whether an email exists except on the password step (generic `INVALID_CREDENTIALS`). Never log codes.

## Test mail outbox (local only)
`MAIL_TEST_OUTBOX=true` (forbidden in production) keeps sent mail in memory; `GET /api/v1/dev/outbox?to=` reads it.

## Checks
```
# second local API with OTP on (port 3014) — see Adda_App/scripts/otp-delivery-check.mjs header
cd Adda_App && node scripts/otp-delivery-check.mjs http://localhost:3014
```
Covers: member / vendor / gateman / delivery sign-in need the code; wrong / reused / locked / resend; forgot password
(unknown email same answer; old password refused; sessions revoked); /auth/google/* is gone (404).
UI: login → code screen (6 boxes, resend countdown, change email), forgot-password screens; 360 / 412 px.
