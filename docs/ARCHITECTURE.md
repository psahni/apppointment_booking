# Nuvortiq Smart Booking — MVP Architecture

**Status: native MVP; patient-booking-first delivery selected. Foundation, clinic login, scheduling and the shared booking service are implemented. WhatsApp conversational booking #49 is implemented on the current review branch; real email transport and live Meta setup are not verified.**

## Scope and stack

Build a native booking application for **one clinic, one branch and one doctor**. Patients book through the application's hosted page or a website button. PostgreSQL owns availability and appointments; Google Calendar is an optional outbound mirror.

Use Next.js, TypeScript, PostgreSQL, **Drizzle ORM/Drizzle Kit**, Tailwind and shadcn/ui. Keep one modular codebase with areas for authentication, clinic settings, scheduling, booking and notifications. Saved email and WhatsApp notifications dispatch after HTTP responses through Next.js `after()`; there are no notification worker processes. Google Calendar work is outside this notification queue.

Multiple clinics/branches/doctors, tenant infrastructure, payments and clinical records are deferred. Keep clear module boundaries so later enhancements can use deliberate migrations.

## Login and permissions

| User | Login | Access |
| --- | --- | --- |
| Patient | Email + one-time code at `/login` | Book appointments, view linked history and cancel their own future confirmed visits. |
| Doctor/admin | Bootstrap email + four-digit PIN at `/admin` | Manage appointments, availability, staff, settings and integrations. |
| Staff | Email + one-time code at `/admin` | Manage appointments within permissions assigned by the doctor. |

Admin and staff share the same two-step `/admin` interface, without a role selector or pre-login role detection. Initially show only Email and PIN inputs, Sign in, and a Send code link/button below PIN. The admin signs in with Email + PIN. Staff enter Email and select Send code without filling PIN; after the request succeeds, replace both inputs with one Code input and Sign in. Retain the email from step one in flow state and clear the PIN; code verification submits the retained email and code, never a PIN. The UI state selects the requested method; the server validates the account and credentials. Staff PIN attempts are always rejected. Keep code-request responses generic and do not infer role/method from credential length. This screen is M2 work.

The doctor is the admin. An explicit, idempotent bootstrap creates only the initial admin using an operator-configured email and four-digit PIN. No PIN is hardcoded. The admin adds staff, who receive email login codes; no passwords are used. Admin PIN changes require a staff-scoped admin session and current PIN, and revoke that admin's existing sessions. Forgotten-PIN recovery is later M2 work.

New and returning patients use the same email-code sign-in. Create the patient account only after successful code verification; collect booking details in the later confirmation form. There is no separate patient signup screen.

Use Better Auth with its Drizzle adapter and [email OTP](https://better-auth.com/docs/plugins/email-otp) for patients/approved staff. A small admin-PIN plugin uses library sessions and a separate protected PIN hash. Staff OTP login checks active staff access and rejects admin accounts; the admin uses PIN login instead. Patient registration must never create staff access, and patient sessions cannot open the admin interface, even for the same email. Only the admin creates staff accounts.

Email codes are expiring and single-use. Protect PIN hashes using the server secret and a slow salted hash. Five failed PIN attempts lock the account for 15 minutes using serialized database counters. Use request limits, secure cookies and server-side access checks. SMS login and two-factor setup are deferred.

For local testing only, `AUTH_TEST_MODE=true` enables requested code `0000` for patient sign-in, including automatic registration of new patients. Staff/admin must already exist and be active. No email is sent in this mode. Admin test login uses `0000` instead of the PIN. Production/non-loopback origins reject test mode. It cannot create clinic accounts, reset PINs or bypass disabled accounts/lockout.

M1 isolates patient and staff identities in separate PostgreSQL auth schemas, endpoint paths and cookies. The [auth revision](specs/AUTH_CODE_REVISION.md) adds bootstrap, access checks and the shared clinic login/workspace. Only required patient/staff login/logout handlers are mounted; codes currently use localhost test mode. Patient listings use explicit account ownership. `/book` protects the patient selection/details/review/confirmation flow; only confirmation creates occupancy through the shared booking service. Admin-only `/admin/staff` adds/lists staff and disables/re-enables access using the existing identity/access tables. Creation is transactional; disabling revokes sessions and pending login codes, and re-enabling requires fresh sign-in. No invitations or custom permission matrix. Active admin/staff can read the daily agenda at `/admin/appointments` and book through `/admin/book` using the shared transactional booking service. Staff may cancel future confirmed clinic-created appointments with a required reason. Only admin can cancel patient-created appointments, block time or add rebooking instructions. Clinic-created visits do not infer patient ownership from email and cannot request WhatsApp delivery. PIN-change screens and real email remain future tasks; advanced shared abuse controls are deferred to M6.

The daily agenda defaults to Confirmed and has a separate Cancelled tab with saved reasons. Status tabs and date selection use URL parameters; completed/no-show visits remain accessible in Other history. Staff cancellation records a clinic actor and never counts as patient self-cancellation.

## Booking and cancellation

- Configure the doctor's weekly hours, holidays, blocked times, duration and buffers.
- Patients sign in before confirming a booking. Receptionist bookings use the same booking rules; link a patient account only through an explicit authorized association.
- After choosing a slot, the patient reviews their name, verified login email and phone in a short form. Selecting or leaving the form creates no reservation; only **Confirm Booking** commits the slot after checking it is still available.
- Lock the doctor's schedule during changes. Database constraints prevent overlapping appointments and blocks.
- Save appointment, reservation, audit, duplicate-request result and any integration jobs together. Confirm only after the transaction commits.
- Duplicate retries safely return the existing result. Rescheduling is atomic; failure preserves the original booking.
- Store appointment instants in UTC, display the clinic's timezone and retain booked duration/buffer snapshots. Schedule edits must not silently invalidate existing bookings.

Patients can cancel their own confirmed appointments before the start time from My appointments. Ask for two hours’ notice; record less than two hours as late, with no fee. After two patient cancellations, wait three hours before self-booking again; patients can call the clinic for help. Patients change time by cancelling and making a separate booking, with availability checked again; no patient rescheduling. After start, direct them to contact the clinic. Cancellation releases buffered occupancy and writes one audit event atomically under the doctor lock; repeated requests do not change other bookings. Retain cancelled history. No cancellation emails are sent until integrations are implemented.

The doctor can cancel a confirmed appointment, record a short nonclinical reason and suggest another time or ask the patient to rebook. If the doctor is unavailable, block the original time in the cancellation transaction. An automatic email includes the cancelled time, optional suggestion and rebooking link. Suggestions do not reserve slots; recheck availability when the patient books again.

Statuses: `confirmed`, `cancelled`, `completed`, `no_show`. Notification failure does not undo cancellation; retry and flag unresolved notices for staff follow-up.

## Integrations

- **Local clinic confirmation preview (#39):** When `SMTP_HOST` is absent or blank, localhost development/test mode saves one `local_booking_emails` template job with each admin/staff booking and logs a redacted simulated email after commit. Request retries recover pending logs and skip completed ones; log failure preserves the booking. No real delivery, background email worker or patient account association.
- **Email bot:** Sends patient login codes, staff login emails and automatic cancellation/rebooking notices through a provider adapter. Deduplicate cancellation notices and show failures to staff. Provider acceptance alone is not proof of delivery.
- **Google Calendar:** Optional outbound create/update/cancel sync to one clinic calendar. The native database remains authoritative during outages. Google events do not block slots, and Google edits do not change native bookings. Encrypt credentials and omit patient contacts from mirrored event details.
- **WhatsApp Phase 1:** Existing website bookings can optionally queue consented notifications for the configured fixed test recipient. Post-response dispatch shares durable status and attempt counts in the common notifications table; uncertain sends are not automatically resent.
- **WhatsApp conversational booking (#49):** A signed Meta webhook and encrypted persistent conversation state reuse patient email OTP identity, shared schedule reads and transactional booking. Sender phone hashes index protected state; the original WhatsApp number is saved encrypted with the appointment and marked verified only for this webhook flow. The patient chooses whether to opt into appointment updates. A committed booking gets a chat confirmation; a later patient cancellation queues a notification atomically only for active consent and a verified WhatsApp number. Cancellation messages use an approved Meta template, with provider calls after commit. Local email-code preview is explicitly development/test only. Meta credentials remain environment-only; there is no real email provider, deployment, paid setup or multi-clinic support in this slice.

Save jobs with booking changes; process provider calls after commit with recoverable claims, retries and reconciliation. Select email/messaging providers before integration implementation; no external accounts or messages are authorized by this document.

## Data protection and verification

Collect minimal patient name, email, phone and booking details. Encrypt contact data and provider credentials. Restrict patient queries to authenticated account ownership; never expose bookings through a phone or reference lookup. Use server validation, forged-request protection, rate limits, private-response cache controls and redacted logs.

Review Drizzle migrations; use restricted runtime and separate migration credentials. Test real PostgreSQL overlap/transaction behavior, email-code/PIN flows, patient/admin separation, PIN lockout/reset, production test-mode rejection, cancellation notices and provider failures. Verify backups and encryption-key restoration.

Before real-patient launch, agree on privacy notices, retention, hosting region, providers and support ownership. Known risks include unverified patient phone numbers, lost email access, provider failures and Calendar drift. Proposed defaults remain 20-minute appointments, zero buffers, 60-minute lead time and a 30-day horizon, with clinic timezone selected during setup.

Active guidance is in this file, [DATABASE.md](DATABASE.md), [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) and [../AGENTS.md](../AGENTS.md). Older archived proposals and the Google-hosted draft are historical references.
