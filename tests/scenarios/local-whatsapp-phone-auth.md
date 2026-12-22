# Scenario: Local Phone-First WhatsApp Booking & Inbound Sign in with WhatsApp (#84)

- **Name:** `local-whatsapp-phone-auth`
- **Channel:** Signed WhatsApp Webhook (`/api/webhooks/whatsapp`) + Patient Web (`/login`, `/appointments`, `/book`) + Admin Agenda (`/admin/appointments`)
- **Target:** Isolated Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#84 (Phone-First WhatsApp Booking & Inbound Sign in with WhatsApp)** end-to-end in a real headless Chromium browser against local PostgreSQL without modifying `.env.local`, sending any live Meta messages, or interrupting any running dev server (and cleans up all synthetic rows when finished):

1. **Phone-first WhatsApp booking (no email OTP):** Sends HMAC-signed Meta webhook messages (`book` → patient name → date → time → `confirm_no_updates`) from a synthetic E.164 phone number and verifies the patient account (`patient_whatsapp_identities`) and confirmed appointment are created without any email verification step.
2. **Inbound "Sign in with WhatsApp" on `/login`:** Opens `/login`, clicks **Sign in with WhatsApp**, verifies the `wa.me` deep link, rendered desktop QR SVG, and `LOGIN <CODE>` text appear, then posts an HMAC-signed `LOGIN <CODE>` webhook message from that same phone number and confirms the waiting browser tab automatically signs in and redirects to `/appointments` displaying the chat-booked visit.
3. **Email-less web booking on `/book`:** Navigates to `/book`, verifies the read-only **Verified email** field is omitted and the patient’s verified WhatsApp phone number is pre-filled, books a second visit on another day, and confirms zero email notification rows are queued in PostgreSQL.
4. **Admin agenda rendering (`/admin/appointments`):** Signs in as admin and confirms the phone-only appointment renders cleanly with `No email on file (WhatsApp booking)` and the patient’s phone number.

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) with migrations applied (`pnpm db:migrate`), admin bootstrapped, and clinic settings + weekly hours configured.
- `.env.local` has `DATABASE_URL`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PIN`, `BOOKING_DATA_KEY`, `PATIENT_AUTH_SECRET`, and `STAFF_AUTH_SECRET`.

## Run
```sh
node scripts/scenarios/local-whatsapp-phone-auth.mjs
```
Optional flags: `--date=YYYY-MM-DD`, `--admin-email=...`, `--admin-pin=...`.

## Pass Criteria
- Phone-first WhatsApp booking completes in chat right after Name with zero email OTP and stores `patient_whatsapp_identities`.
- Clicking **Sign in with WhatsApp** on `/login` displays the `wa.me` URL + QR SVG, and sending the signed `LOGIN <CODE>` webhook causes the browser tab to automatically authenticate and redirect to `/appointments`.
- `/book` pre-fills the verified WhatsApp phone, omits Verified email, commits the booking, and queues zero email notifications.
- `/admin/appointments` displays the phone-only booking cleanly without leaking any `@whatsapp.local` placeholder, and all synthetic rows are cleaned up afterward.
