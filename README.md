# Nuvortiq Smart Booking

Native booking for one clinic, one branch and one doctor. The selected patient-booking-first approach is delivered through small, reviewed tasks.

**Current delivery:** `/admin` supports clinic sign-in; `/login` supports patient email codes and `/appointments` shows only that patient's linked bookings. `/book` supports patient slot selection, details, review and committed confirmation. My appointments lets patients cancel their own confirmed visits before the start time; cancelled visits stay in history. Resend delivery is implemented behind `EMAIL_DELIEVERY_ON`; sender credentials and a verified domain still need configuration before real messages can be sent.

**Testing now:** Follow the [testing steps](docs/TESTING.md). With localhost `AUTH_TEST_MODE=true`, open `/login`, enter a synthetic email such as `patient@example.test`, request a code and enter `0000`. New patients are created automatically after the code is checked; no signup form or seed command is needed.

**Email delivery:** Resend handles patient/staff sign-in codes and appointment confirmation/cancellation notices. Configure `EMAIL_DELIEVERY_ON=true`, `RESEND_API_KEY` and a verified `EMAIL_FROM` sender in the server environment, apply migration `0016_email_delivery.sql`, and run `pnpm worker:email --watch`. The flag is off unless set to the exact string `true`; with it off, the existing localhost-only code and clinic booking previews remain available. The staff agenda shows outbox status and allows retrying definite failures; uncertain sends require checking Resend first. Provider keys and patient addresses are never written to logs. Resend acceptance means the provider accepted the request, not that it reached the inbox. No live sender or real test recipient is configured in this repository.

**Local email-code preview:** For generated one-time codes (instead of the fixed `0000` test code), set `LOCAL_AUTH_EMAIL_PREVIEW=true` in `.env.local`, keep `EMAIL_DELIEVERY_ON=false`, and leave `AUTH_TEST_MODE=false`. Request a patient or staff code, then inspect `.local/email-preview.log`. This is a simulated email only; no email is sent. The log contains the generated sign-in code, is ignored by Git and written with owner-only file permissions. This option is rejected outside local development/test and must never be enabled in production. Keep using synthetic accounts and clear the local log when finished.

**Clinic setup (#6):** After migration, sign in as admin and open **Clinic settings** in the workspace. Save clinic/doctor details, select a timezone, set appointment rules and add weekly opening intervals. Closed days have no intervals; settings persist across restarts.

**Availability (#7):** Open **Availability** in the workspace to preview slots, mark a holiday, set special hours for one date or add/remove a personal break. Restoring weekly hours keeps separately saved breaks. Previewing and selecting a slot do not reserve it; `/book` confirms through the shared booking service.

**Doctor calendar (#20):** Open **Calendar** for Day/Week views: green Available, red Booked and amber Break cards, with text labels. Navigate dates or refresh to see current data in the clinic timezone. This view reads existing reservations, including occupancy saved by patient booking.

**Patient time grid (#35):** Occupied appointment times remain visible as **Unavailable**, including conflicts with appointment buffers. They cannot be selected; the label and explanation work without hover. Breaks, closed hours and other scheduling exclusions keep their existing treatment. The initial date still selects a day with a free slot; an explicitly selected fully booked date shows unavailable times and asks the patient to choose another day. Refresh with **Show times** to see new bookings or released cancellations. Selecting a time reserves nothing.

**Patient booking limit:** One non-cancelled appointment per patient per clinic-local day. Completed/no-show visits count; cancellations permit booking again. Existing clinic/staff-created bookings are exempt; staff booking UI remains deferred.

**Patient cancellation policy (#32):** Give at least two hours’ notice. Patients may cancel until the visit starts; less than two hours is recorded as a late cancellation and shown in patient/admin history. Exactly two hours is on time. After two patient cancellations, wait three hours from the second cancellation before self-booking again, or call the clinic. No cancellation fees or permanent booking bans. To change time, cancel and use **Book another appointment**; availability is checked again and the original stays cancelled if the new booking is abandoned. After start, contact the clinic. Older cancellations remain unclassified. Apply the reviewed migration explicitly before using this feature.

**Doctor appointments (#9, first slice):** After applying the reviewed migration, the admin can open **Appointments** to see patient contacts and all visit statuses for a clinic-local date. Cancel a future confirmed visit with a short nonclinical reason, optional rebooking instruction and optional block of its original buffered time. Cancellation keeps history and commits all changes together. A consented WhatsApp cancellation notice and (when enabled) an email notice include the reason, same-day slots available at cancellation time, and a booking link filtered to that date; slots are not reserved. If no same-day slots remain, the notice says so and lets the patient check other dates. The patient chooses and books independently. WhatsApp requires a verified number and active consent. Rescheduling and status changes remain future work; reschedule emails will be added with that event.

## Run locally

Use Node.js 24 LTS (`.nvmrc`) or Node.js 26 and pnpm 12.18.0. Dependencies are pinned in `pnpm-lock.yaml`.

```sh
npx --yes pnpm@12.18.0 install --frozen-lockfile
npx --yes pnpm@12.18.0 dev
```

Open `http://localhost:3000`. The foundation page works without database credentials. The scripts select Next.js's webpack compiler because Turbopack's CSS subprocess cannot bind a port in this execution environment.

If pnpm is already installed at the pinned version, use `pnpm` directly in place of `npx --yes pnpm@12.18.0` below.

## Local PostgreSQL

Option A: `pnpm db:local` starts a real PostgreSQL 17 instance on `127.0.0.1:54329`, stores development data in ignored `.local/postgres`, and stops on Ctrl+C. Run it as your normal user, not root. The platform binary comes from the pinned development-only `embedded-postgres` package; it is not production infrastructure.

Option B: with Docker installed, run `docker compose up -d --wait postgres` instead. Use only one option at a time because both use port 54329.

In a second terminal:

```sh
cp .env.example .env.local
# Edit .env.local. Generate a DIFFERENT value for each auth secret:
openssl rand -base64 48
openssl rand -base64 48
pnpm db:migrate
```

The example database credentials are for loopback development only. Deployments require separate restricted runtime and migration roles. Never commit `.env.local` or reuse example credentials in production. Migration generation (`pnpm db:generate`) needs no live database. Migrations are applied explicitly, never at app startup.

## Admin bootstrap and local test login

After migration, set `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME` and `BOOTSTRAP_ADMIN_PIN` in ignored `.env.local`. Choose a four-digit PIN other than reserved test code `0000`, then run:

```sh
pnpm db:bootstrap-admin
```

This creates only the admin. Re-running it preserves the existing PIN and does not create staff or patients. No real admin is created until you supply these settings. The server-side PIN-change service requires the current PIN plus an admin session and signs that admin out everywhere after a change; its screen is M2 work. Forgotten-PIN recovery is also M2 work. Keep the staff auth secret stable: it protects PIN hashes, so rotating it needs a controlled PIN reset.

For localhost testing, explicitly set `AUTH_TEST_MODE=true`. An existing admin can use `0000` instead of their PIN; patients can request a login code and enter `0000` without sending email; a new patient is created only after the code is checked. Approved staff can use the same test code for their existing account. Staff must already be approved and active. Staff can never use the PIN endpoint, including with `0000`; they must request an email login code and use the code-verification flow. Unknown clinic accounts, disabled staff, locked PINs and code replay are rejected. Test mode cannot reset a PIN and is rejected in production or on non-loopback origins. Open `/admin` to try the login flow. With test mode disabled, staff email login is unavailable until a provider is connected; admin PIN login still works.

The doctor/admin opens **Staff** from the workspace navigation (`/admin/staff`) to add a receptionist by name and email, list staff, or disable/re-enable access. Creation saves the clinic identity and staff access together; duplicate clinic emails are rejected. Patient identities remain separate even when the email matches. Disabling revokes existing sessions and pending login codes; re-enabling requires a fresh sign-in. No invitation email is sent. Active staff and the admin can open **Appointments** (`/admin/appointments`) for the clinic-local daily agenda and **Book appointment** (`/admin/book`) to select a time, enter patient name/email/phone, review and confirm. Selecting/discarding allocates no time; confirmation uses the shared transactional booking service. A lost response keeps the same request for retry; check the agenda before starting another booking. Clinic-created visits do not automatically link to a matching patient email or send WhatsApp messages. With Resend enabled, a confirmation email is queued with the appointment and delivered by `pnpm worker:email`; otherwise the existing local preview is available only in localhost development/test. Staff may cancel any future confirmed clinic-created appointment with a required reason; admin retains patient-created cancellation, blocking and rebooking instructions. Staff cannot edit availability, settings or staff accounts. The agenda separates Confirmed and Cancelled tabs, preserving the selected date; completed/no-show records remain under Other history.

## Maple Clinic patient demo (#51)

Use the isolated Maple Clinic Neon preview database with synthetic data. From the PR branch, set `MIGRATION_DATABASE_URL` to that database's migration connection and `MAPLE_DEMO_DATABASE_URL` to a connection for the same database. Run:

```sh
pnpm db:migrate
pnpm exec tsx scripts/seed-maple-demo.ts
```

The setup adds three patient accounts and two staff accounts (`reception@mapleclinic.example` and `staff@mapleclinic.example`). Rerunning it preserves existing accounts and bookings. If the app uses a separate runtime database role, give it access to the new `patient_auth.maple_demo_verification` table using the same privileges as the existing patient verification table.

In Vercel, enable `PATIENT_DEMO_MODE=true` for the Maple Clinic preview branch you are testing. Set `APP_URL` to its HTTPS preview URL and check that `DATABASE_URL` points to the seeded Neon preview database. Redeploy the preview to apply those settings.

1. Open `/login?next=/book`. Pick a sample patient, select **Continue**, enter the displayed code and book with dummy details.
2. Sign out and try another sample patient. Check that the first patient's booking only appears under the first account. Try an incorrect code before the correct code and confirm that it is rejected.
3. For a WhatsApp regression check, use the existing demo verification process for a new email/number pair. Start another booking from the same number with the same email and check that it goes straight to available dates. Website demo sign-in does not create a WhatsApp link.

## Maple Clinic patient demo (#51)

Use the isolated Maple Clinic Neon preview database with synthetic data. From the PR branch, set `MIGRATION_DATABASE_URL` to that database's migration connection and `MAPLE_DEMO_DATABASE_URL` to a connection for the same database. Run:

```sh
pnpm db:migrate
pnpm exec tsx scripts/seed-maple-demo.ts
```

The setup adds three patient accounts and two staff accounts (`reception@mapleclinic.example` and `staff@mapleclinic.example`). Rerunning it preserves existing accounts and bookings. If the app uses a separate runtime database role, give it access to the new `patient_auth.maple_demo_verification` table using the same privileges as the existing patient verification table.

In Vercel, enable `PATIENT_DEMO_MODE=true` for the Maple Clinic preview branch you are testing. Set `APP_URL` to its HTTPS preview URL and check that `DATABASE_URL` points to the seeded Neon preview database. Redeploy the preview to apply those settings.

1. Open `/login?next=/book`. Pick a sample patient, select **Continue**, enter the displayed code and book with dummy details.
2. Sign out and try another sample patient. Check that the first patient's booking only appears under the first account. Try an incorrect code before the correct code and confirm that it is rejected.
3. For a WhatsApp regression check, use the existing demo verification process for a new email/number pair. Start another booking from the same number with the same email and check that it goes straight to available dates. Website demo sign-in does not create a WhatsApp link.

## Checks

```sh
pnpm check                # lint, strict TypeScript, environment/mail unit tests
pnpm test:integration     # starts and removes its own disposable real PostgreSQL
pnpm exec playwright install chromium # once, for browser checks
pnpm test:e2e             # isolated Next.js + PostgreSQL, synthetic login accounts
pnpm build               # production build, no DB/auth credentials needed
pnpm start               # serve the production build
```

Integration tests never connect to an existing development/production database. They generate a random password and local port, replay migrations, and check transactions plus isolated patient/staff email codes, admin PIN bootstrap/reset/lockout and test-mode restrictions. Provider responses are mocked; no email is sent by tests. Platform/database logs and credentials are not echoed. Browser tests use their own temporary source copy and database, preserving the running dev server. Shared abuse infrastructure is deferred to M6.

CI is configured for GitHub Actions and runs on pushes and pull requests. Check the review branch's Actions results for remote verification. Local test and build evidence is recorded in [M1](docs/specs/M1_FOUNDATION.md). Current login flows are covered by Chromium desktop/mobile checks.

## Spec-driven workflow

1. Define the task's outcome, acceptance criteria and boundaries in its GitHub issue.
2. Implement only that slice and its meaningful behavior tests.
3. Record changed-file purposes, important logic, checks and limitations in its PR description.
4. Review the working milestone before expanding to the next slice.

See [implementation plan](docs/IMPLEMENTATION_PLAN.md), [architecture](docs/ARCHITECTURE.md), [database design](docs/DATABASE.md) and [agent guidance](AGENTS.md). The admin workspace provides the hosted `/book` link and a copyable HTML website button. Patients sign in, choose a slot, enter name/phone and review before **Confirm booking** creates occupancy. Calendar and notification jobs remain future integration tasks.

## WhatsApp Phase 1 (Meta test account)

The optional booking checkbox records appointment-specific consent and its server timestamp. My appointments offers **Withdraw WhatsApp consent**, retaining the original consent and withdrawal time. Only active consent queues a booking-created notification. Existing bookings have no consent and are not backfilled. Consent is part of the request identity; replaying a confirmation cannot restore withdrawn consent.

Apply reviewed migration `0008_whatsapp_phase_one.sql` explicitly with the normal migration command before using this code. It adds separate consent, notification and attempt tables; it preserves booking data and the GiST overlap constraint. The web process saves consent and one unique notification job with the appointment transaction. Delivery is selected with `WHATSAPP_USE_WORKER`. No Meta call runs in booking logic. Failed/abandoned bookings send nothing; notification failures never undo bookings.

Configure the `WHATSAPP_*` entries from `.env.example` in ignored `.env.local`. Use Meta's test phone-number ID and your own pre-verified test recipient. **Every message goes to that fixed recipient, regardless of the appointment phone number.** Use synthetic bookings only. Credentials stay server-side; no token, recipient, raw API body or patient contacts are printed. Enabled Phase 1 workers reject production mode. Keep `WHATSAPP_ENABLED=false` until ready for authorized test sends.

```sh
pnpm worker:whatsapp          # process currently due jobs, then exit
pnpm worker:whatsapp --watch  # poll for new jobs and safe bounded retries
```

With `WHATSAPP_USE_WORKER=true` (the default), starting an enabled worker makes real API calls to the configured test recipient. The booking request returns without waiting for Meta. Disabled workers exit without database access or sending. The worker also exits without sending when `WHATSAPP_USE_WORKER=false`. Pending consented jobs remain saved while disabled; review them before enabling. Jobs for cancelled/started visits or withdrawn consent are suppressed. Withdrawal stops pending notifications; an already in-flight send cannot be recalled.

**Request delivery:** Set `WHATSAPP_ENABLED=true` and `WHATSAPP_USE_WORKER=false`, then restart the app. No worker is needed. After the appointment commits, the confirmation request awaits one Meta send for that appointment with a three-second API timeout, then returns the normal successful booking receipt even if Meta fails. It uses the same consent checks, unique job and attempt records as the worker; it never drains other appointments’ jobs. Definite failures stop without automatic retries; timeouts remain uncertain and are not automatically resent. A clear server warning says the notification could not be sent or confirmed and the appointment remains confirmed, with safe status/error codes. Notification configuration/database failures after commit also preserve the booking response. The three-second limit covers Meta, not the database work.

Restart both processes when changing delivery mode. Shared claims prevent duplicate sends if old and new processes briefly overlap. Previously failed/uncertain jobs are not reset by changing the flag. Pending jobs remain saved; in request mode they require the matching confirmation request to be retried or later worker processing.

`no_parameters` mode supports the available `hello_world` template as a connectivity test; it does **not** confirm appointment details. For a useful appointment confirmation, configure an approved template in `appointment` mode whose two body parameters are the local visit date/time and timezone. Template availability/approval must be checked in your Meta account. This phase neither creates templates nor assumes plain-text messages are available outside the customer-service window.

Inspect `whatsapp_notifications` for pending/sending/accepted/failed/uncertain/suppressed state and `whatsapp_attempts` for each attempt, safe error code, API message ID and timestamps. **Accepted means API acceptance, not delivery.** In worker mode, explicit HTTP 429 rejections retry at most three total attempts; other rejections stop. In request mode, each event has one automatic send attempt, including rate-limit failures. Timeouts, server errors, malformed success responses and interrupted sends become uncertain and are not automatically resent, because Meta does not provide exactly-once sending here. Investigate uncertain outcomes before any manual intervention. Worker crashes during result persistence leave a sending job that becomes uncertain on recovery.

Phase 2 covers production sender registration, dynamic patient recipients and further tracking. Reminders, cancellation messages and webhooks are not implemented in Phase 1. Local verification uses Meta mocks; real sending requires locally configured test credentials and the approved recipient.


## WhatsApp conversational booking (#49)

Apply migrations `0010_whatsapp_conversations.sql` through `0012_whatsapp_patient_links.sql` before enabling this feature. Set `LOCAL_AUTH_EMAIL_PREVIEW=true`, leave `AUTH_TEST_MODE=false`, and enable `WHATSAPP_CONVERSATION_ENABLED=true` only for local/test. The generated email verification code is written to the ignored, owner-only `.local/email-preview.log`; no email is sent. The WhatsApp number comes from the signed Meta webhook and is stored with the appointment inside the existing contact-encryption envelope. The first WhatsApp verification links the signed sender number to the verified patient account. Returning patients can use that same number and email to book without a new code. A different number requires an email code and explicit confirmation to replace the link. The flow reads availability from the shared scheduling service and commits through the shared booking service.

In Meta's Developer Console, configure the WhatsApp Cloud API phone number ID in `WHATSAPP_PHONE_NUMBER_ID`, the access token/API version, the app secret and a random webhook verify token in `.env.local`. Set the callback URL to `https://<your-https-tunnel>/api/webhooks/whatsapp`, enter the same verify token in Meta, and subscribe the WhatsApp Business Account to `messages`. Keep tokens in `.env.local`; do not paste them into issues or source control. The existing Phase 1 `WHATSAPP_TEST_PHONE_NUMBER_ID` and fixed recipient remain separate.

For a synthetic local webhook check, start the app, enable the local preview, and use a tunnel URL when completing Meta's webhook verification. To exercise the signed local endpoint without Meta, export the app secret in your shell and send a synthetic webhook:

```sh
payload='{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"messages":[{"id":"wamid.local.1","from":"919876543210","text":{"body":"Hi"}}]}}]}]}'
signature=$(printf '%s' "$payload" | openssl dgst -sha256 -hmac "$WHATSAPP_APP_SECRET" -hex | awk '{print $2}')
curl -i -X POST http://localhost:3000/api/webhooks/whatsapp \
  -H "X-Hub-Signature-256: sha256=$signature" \
  -H 'Content-Type: application/json' --data-binary "$payload"
```

Complete the chat with the configured synthetic WhatsApp test recipient: send **Hi**, select booking, enter a synthetic name and email, read the generated code in `.local/email-preview.log`, then choose a date/time. The final prompt offers WhatsApp updates or confirmation only. The booking confirmation reply is sent only after the booking transaction commits. Cancellation notifications are queued atomically only for a WhatsApp-origin booking with active consent. With worker mode enabled, run `pnpm worker:whatsapp --watch`; with `WHATSAPP_USE_WORKER=false`, a cancellation request makes one bounded post-commit attempt. Meta acceptance is recorded as acceptance, not delivery. No external account setup, paid provisioning or deployment is performed by this code; email delivery is also mocked in automated tests.

Patients can type **Cancel my last appointment** or choose **Cancel appointment** from the menu once the chat verifies their account and finds an upcoming confirmed appointment. For a local smoke test, book a synthetic appointment, send **Hi**, choose **Cancel appointment**, and check that **Keep appointment** leaves it confirmed. Repeat and select **Confirm cancellation**, then check the cancellation in the agenda. Migration `0014_whatsapp_patient_cancellation.sql` must be applied before this chat flow is used.

### Create the WhatsApp cancellation template

Meta requires an approved template when the clinic starts a WhatsApp conversation or messages a patient outside the 24-hour window after the patient's last message. The app uses this template for every cancellation notice because the doctor can cancel after that window closes. Immediate booking confirmations in the WhatsApp chat use a regular reply. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

1. Open [WhatsApp Manager](https://business.facebook.com/wa/manage/message-templates/) and select the account that owns the app's sender number.
2. Go to **Message templates → Manage templates → Create Template**. Select **Utility → Default → Next**.
3. Name it `appointment_cancelled`, select **English (US)**, and paste this body:

   > Your clinic appointment scheduled for {{1}} ({{2}}) has been cancelled. Reason: {{3}}. Same-day slots currently available: {{4}}. These are not reserved and may be taken. Choose a time here: {{5}}

4. Enter sample values `26 Nov 2026, 15:30` for `{{1}}`, `Europe/London` for `{{2}}`, `Doctor unavailable` for `{{3}}` (short nonclinical cancellation reason), `15:30, 16:00` for `{{4}}` (same-day available slots, or the no-slots message), and `https://clinic.example/book?date=2026-11-26` for `{{5}}` (booking link). Select **Submit for Review**.
5. Wait for **Active**. The app defaults are `WHATSAPP_CANCELLATION_TEMPLATE_NAME=appointment_cancelled` and `WHATSAPP_CANCELLATION_TEMPLATE_LANGUAGE=en_US`. Book a demo appointment in WhatsApp, opt in to updates, cancel it as the doctor, and check the patient's chat. Meta template approval and actual sending require the configured sender and credentials.

## Local clinic booking email preview

Apply reviewed migration `0009_local_booking_email.sql` with `pnpm db:migrate`, then leave `SMTP_HOST` unset or blank and set `EMAIL_DELIEVERY_ON=false` in `.env.local`. The local preview is the fallback when no SMTP host is configured, and runs only in localhost development/test. This preview is superseded by Resend delivery when the feature flag is true. Only new admin/staff bookings queue a preview; patient bookings and existing appointments are unchanged. No provider is contacted by the preview.

After the appointment commits, the server terminal logs JSON with `event: "booking_email_simulated"`, `delivery: "simulated email sent — no real email sent"`, a redacted recipient, subject and message body. The message includes the booked local date/time/timezone, duration, reference and clinic contact instructions. Patient name/email/phone are omitted. This log confirms local simulation only; nothing reaches an inbox.

The unique `local_booking_emails` job saves the template with the appointment. Completed request retries do not log again; a logging failure leaves `logged_at` null and preserves the successful booking response. Retrying the original confirmation request within its 24-hour window processes that pending preview. A process/database failure after printing but before saving `logged_at` can print the simulation again on recovery; this is not an exactly-once real delivery mechanism. Do not use this preview as a real mail provider or delivery record. Real email uses the separate `email_notifications` outbox and worker.
