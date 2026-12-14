# Nuvortiq Smart Booking — Code Review Invariants Reference

Use this checklist during Step 3 of the `code-review` skill. Check every section relevant to the files in the diff.

---

## 1. Auth, Sessions & Role Boundaries

- **Strict identity isolation:** Patient (`patient_auth`, `/api/auth/patient/*`) and clinic (`staff_auth`, `/api/auth/staff/*`) schemas, routes, cookies, and sessions must stay completely separate. A patient session must **never** grant admin/staff access, even when the email matches a clinic account.
- **Minimal mounted auth endpoints:** Only required sign-in/sign-out/OTP endpoints are exposed; unknown actions return 404.
- **Shared `/admin` two-step login:** Initial view shows only Email, PIN, Sign in, and Send code below PIN. No role selector or pre-login role UI differences; never infer auth method from code/PIN length. Switching to Send code retains the email in flow state and clears PIN. Server checks enforce role—staff PIN login is always rejected, and code-request responses stay generic to avoid account enumeration.
- **Admin PIN security:** Protected salted hash using the server secret; serialized persistent DB attempt counter and lockout (5 failures → 15 min). Explicit bootstrap (`scripts/bootstrap-admin.ts`) creates only the single admin, is idempotent, and never overwrites an existing PIN. PIN changes require an admin session + current PIN and revoke that admin's sessions.
- **Test & preview mode guards:**
  - `AUTH_TEST_MODE=true` (`0000` after code request), `LOCAL_AUTH_EMAIL_PREVIEW=true`, and local booking email simulation must be **rejected in production and on non-loopback origins**.
  - Test mode never creates clinic accounts, resets PINs, bypasses disabled/locked accounts, or persists `0000` as a PIN.
  - `PATIENT_DEMO_MODE=true` is preview-only, keeps patient accounts isolated, and never creates a WhatsApp link.
- **Admin vs. staff authorization:**
  - Only **admin** can access `/admin/settings`, `/admin/availability`, `/admin/staff`, `/admin/calendar`, cancel **patient-created** appointments, block original time on cancellation, or set rebooking instructions.
  - Active **staff** (and admin) can use `/admin/appointments`, `/admin/book`, and cancel future confirmed **clinic-created** appointments with a required short nonclinical reason.
  - Disabling staff revokes active sessions and pending login codes; re-enabling requires fresh sign-in.
- **Ownership & linking:** Patients only read/cancel appointments explicitly linked via `patient_user_id` (never by matching phone, email, or reference lookup). Clinic-created bookings (`source = 'clinic'`) must have `patient_user_id = null`, never auto-link a patient account, and never request WhatsApp delivery.

---

## 2. Scheduling, Transactions & Booking Policies

- **Locking & non-overlap:** Availability, booking, and cancellation mutations must lock the singleton `doctor_profile` row (`id = 1`) inside the transaction and rely on PostgreSQL's exclusion constraint to prevent overlapping occupancy (appointments + buffers + manual blocks).
- **No premature reservation:** Browsing slots, previewing availability, or filling/abandoning booking details must never create occupancy. Only explicit confirmation commits a reservation.
- **Atomic commits & idempotency:**
  - Booking commits `appointments`, `reservations`, `booking_audit`, actor-scoped `booking_requests`, and enabled `notifications` (or `local_booking_emails`) in **one** DB transaction. Confirm to the caller only after commit.
  - `booking_requests` is keyed by `(actor_kind, actor_id, request_id)` with a request fingerprint (including WhatsApp consent choice), replayable for 24 hours, and rejected after expiry. Replaying a confirmation cannot restore withdrawn consent.
  - `booking_requests.receipt` must **never** store patient contacts.
- **Time & timezone semantics:**
  - Store instants and occupancy in UTC (`timestamptz`) alongside booked `timezone`, `duration_minutes`, `buffer_before_minutes`, and `buffer_after_minutes` snapshots.
  - Use clinic-local dates for weekly hours, `day_overrides`, daily agenda, and patient daily limits.
  - Holiday/special-hours overrides replace that date's weekly hours; restoring weekly hours must preserve manual breaks (`reservations.kind = 'block'`).
  - Settings edits must never silently rewrite or invalidate existing bookings.
- **Patient daily limit:** At most one non-cancelled patient-created booking per clinic-local day (`completed` and `no_show` count; `cancelled` allows rebooking; clinic-created bookings are exempt).
- **Patient cancellation policy:**
  - Only the patient's own `confirmed` appointment before `starts_at` (after start, direct to clinic).
  - `< 2 hours` before start is recorded as late (`patient_cancellation_late = true`); **exactly** 2 hours is on time (`false`).
  - After 2 patient cancellations, enforce the 3-hour self-booking cooldown from the 2nd cancellation.
  - No patient rescheduling (cancel then book separately).
  - Releases occupancy, preserves appointment history, and writes one `cancelled` audit row atomically.
- **Clinic cancellation policy:**
  - Future `confirmed` visits only. Atomic save of `cancelled_by_staff_id`, `cancelled_at`, short nonclinical `cancellation_reason` (1–160 chars; required for staff; neutral `"Cancelled at your request"` for patient-initiated notices), `rebooking_instruction` (≤ 300 chars), and `original_time_blocked`.
  - When blocking, convert only that cancelled appointment's detached reservation into a manual block preserving original UTC buffers. Retries must not recreate a block later removed via Availability.
  - Same-day available slots included in notices are snapshots only—never reserved.

---

## 3. Database, Drizzle Migrations & Data Protection

- **Explicit, reviewed migrations:** Migrations live in ordered `drizzle/*.sql` files and are applied explicitly via `pnpm db:migrate` / `pnpm db:migrate:preview`—never at app startup and never via schema push in production. Do not introduce Prisma.
- **Preserve `reservation_no_overlap`:** Migration `0003_availability_overrides.sql` created a SQL-only GiST exclusion constraint:
  ```sql
  ALTER TABLE "reservations" ADD CONSTRAINT "reservation_no_overlap"
    EXCLUDE USING gist (tstzrange("starts_at", "ends_at", '[)') WITH &&);
  ```
  Verify every new migration does **not** drop, weaken, or break this constraint, existing `CHECK` constraints, or historical appointment/notification data.
- **Schema/SQL consistency:** Drizzle schema constraints (`src/db/schema/*.ts`) must match the generated SQL and migration journal (`drizzle/meta/_journal.json`).
- **Encryption & redaction:**
  - Booking contacts use AES-256-GCM with dedicated `BOOKING_DATA_KEY` (32 random bytes, base64)—never reuse `PATIENT_AUTH_SECRET` or `STAFF_AUTH_SECRET`.
  - WhatsApp conversation state is encrypted and indexed by a keyed hash of the sender number; no raw payloads or OTPs stored.
  - Logs, API errors, `booking_requests.receipt`, and `local_booking_emails` must never contain patient contacts (name/email/phone), auth codes, PINs, tokens, API keys, or raw provider payloads.
- **Least privilege & preview guards:** Keep `DATABASE_URL` (runtime) and `MIGRATION_DATABASE_URL` (migrations) separate; keep Neon preview safeguards in `scripts/migrate.ts` intact.

---

## 4. Notifications, Email & WhatsApp

- **No provider calls inside DB transactions:** Notification intent rows (`notifications` table, unique on `(appointment_id, event, channel)`) are saved inside the appointment/cancellation transaction; provider HTTP calls run **only after commit/response** via Next.js `after()`. There is no separate notification worker process or `WHATSAPP_USE_WORKER` flag.
- **Failure isolation:** Email/WhatsApp provider errors or timeouts must never roll back or fail a committed booking or cancellation.
- **Status machine & safe retries:**
  - Preserve distinct statuses: `pending`, `sending`, `accepted`, `failed`, `uncertain`, `suppressed`.
  - `accepted` means provider API acceptance, **not** patient delivery—check UI copy and docs for accuracy.
  - Staff retry may safely retry `pending` or definite `failed` rows; **`uncertain` outcomes must never be automatically or blindly resent**.
  - Suppress pending notifications if the visit is cancelled/started or WhatsApp consent was withdrawn.
- **Email delivery gating:** Resend runs only when `EMAIL_DELIEVERY_ON` is the exact string `"true"` (keep the agreed spelling). Local simulated booking email preview runs only on localhost dev/test when `EMAIL_DELIEVERY_ON` is off and `SMTP_HOST` is absent/blank.
- **WhatsApp consent & verification:**
  - Website consent is optional, appointment-specific, timestamped, and withdrawable (retaining both timestamps; check `whatsapp_consent_withdrawal`).
  - Only send WhatsApp notices when consent is active **and** recipient is verified (`appointments.whatsapp_number_verified = true` from a signed webhook, or Phase 1 fixed test recipient). Never infer verification from a typed phone number.
  - Phase 1 fixed test sender must remain blocked in production runtimes (Vercel Production and non-preview prod); Vercel Preview opt-in must remain explicitly gated.
  - Cancellation notifications outside the 24-hour customer-service window use the approved Meta template (`appointment_cancelled`) with reason, same-day slots (or no-slots text), and date-filtered booking link.
- **Inbound webhook (`/api/webhooks/whatsapp`):**
  - Must verify Meta `X-Hub-Signature-256` HMAC using `WHATSAPP_APP_SECRET` before parsing/acting on messages.
  - Deduplicate inbound Meta message IDs via `whatsapp_webhook_messages`.
  - Reuse shared scheduling and booking services (never bypass slot/limit/transaction rules).

---

## 5. HTTP Boundaries, UI & Hygiene

- **Input & request protection:** Validate all untrusted inputs with Zod at server boundaries; check `Origin` against configured `APP_URL` on state-changing routes; set `Cache-Control: no-store` on private and auth responses; keep `export const dynamic = "force-dynamic"` where dynamic private data is served.
- **Existing protections preserved:** Do not remove or weaken existing rate/attempt limits, cookie flags, or CSRF/origin checks (deferred M6 hardening does not excuse regressing existing guards).
- **Accessible, honest UI:** Unavailable slots remain clearly labeled without hover; status messages do not overclaim delivery; errors remain user-safe without leaking internal stack traces or provider bodies.
- **Minimal, accurate docs & config:** Update `.env.example` or `README.md` if env vars or operational behavior changed; do not add unnecessary extra documentation files.
