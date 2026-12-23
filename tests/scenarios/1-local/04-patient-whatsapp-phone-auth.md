# Scenario: Local Phone-First WhatsApp Booking & Inbound Sign in with WhatsApp (#84)

- **Name:** `local-whatsapp-phone-auth`
- **Channel:** Signed WhatsApp Webhook (`/api/webhooks/whatsapp`) + Patient Web (`/`, `/login`, `/appointments`, `/book`) + Admin Agenda (`/admin/appointments`)
- **Target:** Isolated Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#84 (Phone-First WhatsApp Booking & Inbound Sign in with WhatsApp)** end-to-end in a real headless Chromium browser against local PostgreSQL without modifying `.env.local`, sending any live Meta messages, or interrupting any running dev server (and cleans up all synthetic rows when finished):

1. **Home page logged-out check (`/`):** Confirms the **Book on WhatsApp** button (`https://wa.me/...?text=book`) renders on `/` without logging in.
2. **First-time phone-first WhatsApp booking (no email OTP):** Sends HMAC-signed Meta webhook messages (`book` → Name → Visit Type if >1 → Date → Slot → `confirm_no_updates`) from a synthetic E.164 phone number and verifies `patient_whatsapp_identities`, the confirmed appointment (`whatsapp_number_verified = true`), the `/appointments` link in the confirmation reply, and zero email notification jobs.
3. **Returning WhatsApp user shortcut:** Sends `book` again from the same phone number and confirms the bot **skips Name & code** and jumps directly to `SELECTING_VISIT_TYPE` or `SELECTING_DATE`.
4. **Inbound "Sign in with WhatsApp" on `/login`:** Opens `/login?next=/appointments`, clicks **Sign in with WhatsApp**, verifies the `wa.me` deep link, rendered desktop QR SVG, and `LOGIN <CODE>` text appear, then posts an HMAC-signed `LOGIN <CODE>` webhook message from that same phone number and confirms the waiting browser tab automatically signs in, redirects to `/appointments`, and displays the WhatsApp-booked visit.
5. **Email-less web booking on `/book` & admin agenda (`/admin/appointments`):** Books a second visit on another day on `/book` (verifying Verified email is hidden and the verified WhatsApp phone is pre-filled, with zero email jobs queued), then signs in as admin on `/admin/appointments` to verify `No email on file (WhatsApp booking)` renders cleanly without leaking `@whatsapp.local`.

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) with migrations applied (`pnpm db:migrate`), admin bootstrapped, and clinic settings + weekly hours configured.
- `.env.local` has `DATABASE_URL`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PIN`, `BOOKING_DATA_KEY`, `PATIENT_AUTH_SECRET`, and `STAFF_AUTH_SECRET`.

## Run
```sh
node scripts/scenarios/local-whatsapp-phone-auth.mjs
```
Optional flags: `--date=YYYY-MM-DD`, `--admin-email=...`, `--admin-pin=...`.

## Pass Criteria
- Home page displays **Book on WhatsApp** (`?text=book`) for logged-out visitors.
- First-time WhatsApp booking completes in chat with zero email OTP, stores `patient_whatsapp_identities`, and includes the `/appointments` link in the confirmation reply.
- Returning WhatsApp `book` skips Name and jumps straight to visit type / date selection.
- Clicking **Sign in with WhatsApp** on `/login` displays the `wa.me` URL + QR SVG, and sending the signed `LOGIN <CODE>` webhook automatically signs in the browser tab and displays the chat booking on `/appointments`.
- `/book` pre-fills the verified WhatsApp phone, omits Verified email, commits a second booking, queues zero email notifications, and `/admin/appointments` renders cleanly without leaking `@whatsapp.local`.
