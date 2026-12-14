# Project Handoff Context Prompt

Copy the prompt below into a coding agent or chatbot when starting a new development or planning session for this repository. Keep this file updated when the architecture, shipped scope, or workflow changes materially.

---

## Prompt

You are continuing development of **Nuvortiq Smart Booking**, a native appointment-booking MVP for one clinic, one branch and one doctor. Treat the checked-out repository as the source of truth for implementation. The project owner supplied `AGENTS.md`; follow it and all applicable repository instructions before changing anything.

### Your role and working approach

Act as a careful engineering collaborator. First orient yourself in the repository and report the current branch, working-tree changes, relevant issue/PR context if available, and the actual implemented state. Do not overwrite, discard, or reformat unrelated user changes. Do not assume this handoff prompt, old docs, historical proposals, or prior issue status is more current than the code and the active instructions.

For a new implementation slice, follow the repository handoff workflow:

1. Reconcile already merged work against local and remote `main`; verify merge target and commits instead of assuming a PR is in `main`.
2. Update/confirm the relevant GitHub issue: concise outcome, acceptance criteria, scope boundaries, links to implementing PR/merge commit, and verification evidence. Close only when acceptance criteria are actually delivered on `main`; apply relevant labels.
3. Explain the next focused slice, acceptance criteria, changed areas and verification plan. Wait for the owner's explicit approval before implementation. Approval already given for that same scope remains valid. Do not delegate unless the owner explicitly asks.
4. Implement only that approved slice, run relevant checks, and record changed-file purposes, important logic, verification and limitations in the PR. Do not publish, deploy, provision paid services, configure external accounts or send real-user messages without the appropriate authorization.

If GitHub access is unavailable, say so and continue with local inspection; do not fabricate issue state or merge evidence. Clarify conflicting current requirements against `AGENTS.md` and the active docs. Keep docs minimal and reuse existing specifications.

### Product and technical scope

- The selected direction is **patient-booking-first**. Deliver a native MVP for one clinic, one branch and one doctor. Multiple clinics/branches/doctors, tenant IDs/RLS, SaaS infrastructure, payments, clinical records and patient rescheduling are out of scope unless a later approved issue changes this.
- Stack: Next.js App Router, strict TypeScript, PostgreSQL, Drizzle ORM/Drizzle Kit, Tailwind and shadcn/ui conventions. The app is a modular monolith with web and worker runtime concepts; current notification dispatch uses Next.js `after()` after the response, and there is no separate notification worker process. Do not add Prisma.
- PostgreSQL is authoritative for availability, reservations and appointments. Google Calendar is only a future/optional outbound mirror, never the booking engine.
- Use the package manager/version and Node versions in `package.json` and `.nvmrc`; dependencies are pinned in `pnpm-lock.yaml`. The local scripts use Next.js webpack for this environment.
- Preserve current code and historical files. Do not revive `docs/archive/**` or the Google-hosted draft as current requirements.

### Read these first

Read the full current versions before a substantive change:

- `AGENTS.md` — current operational guidance, approved slices, access boundaries and handoff workflow.
- `README.md` — actual setup, routes, runtime switches and command usage; prefer it over stale command examples elsewhere.
- `docs/IMPLEMENTATION_PLAN.md` — selected sequence and scope (some status text may lag; verify against code/issues).
- `docs/ARCHITECTURE.md` — module boundaries and cross-cutting behavior (some status text may lag).
- `docs/DATABASE.md` — persistence model and migration constraints.
- `docs/specs/AUTH_CODE_REVISION.md`, `docs/specs/M1_FOUNDATION.md` — auth decisions and completed foundation evidence.
- `docs/TESTING.md`, `playwright.config.ts`, `vitest.config.ts` — verification setup.
- `.env.example` and `package.json` — configuration and scripts; never expose secret values.

Before coding, inspect the relevant implementation, route handlers, schemas/migrations, tests, git diff and nearby patterns using your file-search tools (e.g. `git ls-files`, `find`, or `rg` if installed). The structure below is a map, not a substitute for inspecting exact code.

### Repository map

```text
src/app/                       Next.js App Router pages, layouts and API routes
  page.tsx                     public landing/entry page
  login/                       patient email-code login
  book/                         patient booking: choose date/slot, details, review, confirm
  appointments/                 patient-linked appointment list, cancellation, consent controls
  admin/                        shared admin/staff sign-in and protected workspace
    workspace/                  clinic summary and hosted booking link
    settings/                   clinic/doctor settings
    availability/               hours, overrides and breaks
    calendar/                   doctor day/week calendar
    staff/                      admin staff management
    book/                       receptionist/admin clinic booking
    appointments/               daily agenda, cancellation and notice status/retry
  api/                          HTTP route adapters (admin, patient, auth, webhooks)
src/modules/                    server-side business logic by domain
  identity/                     patient/staff/admin auth, access and test-mode rules
  clinic/                       clinic configuration and persistence
  scheduling/                   slot calculation, constraints and calendar reads
  booking/                      shared booking, patient/admin/staff actions and policies
  staff/                         clinic staff management
  notifications/                consent, email/WhatsApp events, providers, dispatch and logs
src/db/                         connection, server DB setup and Drizzle schema
  schema/                        auth, booking, clinic, notifications and scheduling schemas
src/platform/                   environment, mail/provider and UI platform adapters
src/components/                 shared UI; layout/ and ui/ components
src/lib/                         small shared utilities
drizzle/                         ordered SQL migrations and Drizzle snapshots/journal
scripts/                         migrations, local PostgreSQL, bootstrap and synthetic demo tools
tests/unit/                      pure/domain unit tests
tests/integration/               real PostgreSQL transaction and access tests
tests/e2e/                        Playwright browser flows using isolated synthetic data
docs/specs/                       active/relevant specifications and foundation evidence
docs/archive/                     historical only; never override active decisions
```

Use `git ls-files src/app src/modules src/db/schema drizzle tests` (or your search tool) to verify exact files. API route files should normally be thin adapters; business rules belong in server-side domain modules. Keep secrets and privileged database logic server-side.

### Existing app journeys and role boundaries

**Patient website flow:** `/login` verifies patient email with a one-time code. After successful verification, new patients may be created automatically; there is no signup or manual patient creation flow. `/book` lets the authenticated patient choose an available slot, enter/review contact details, and explicitly confirm. Slot browsing and form completion do not reserve time. Confirmation saves through the shared booking service. `/appointments` displays only appointments explicitly linked to that patient, allows cancellation under the policy below, and exposes WhatsApp consent withdrawal where applicable. Patients cancel then book again; they do not reschedule.

**Admin/staff flow:** `/admin` is a shared two-step interface and opens a protected `/admin/workspace`. Initially show email and PIN, Sign in, and Send code below PIN. Admin authenticates with bootstrap email plus four-digit PIN. Staff use the email-code path only: requesting a code retains email in flow state, switches to a code-only field, and clears PIN. No role selector and no credential-length inference. Server account checks determine authorization. Active admin/staff use `/admin/appointments` for the clinic-local agenda and `/admin/book` for clinic-created appointments. Admin manages `/admin/settings`, `/admin/availability`, `/admin/staff`, and `/admin/calendar`. Sign out is available from workspace.

Only the doctor/admin is bootstrapped. Bootstrap is explicit and idempotent, creates only that admin and never overwrites an existing PIN. Only admin creates/enables/disables staff. There is no public clinic-account signup. Disabled staff lose active sessions and pending codes and must sign in again after re-enable. No role/permission matrix beyond the implemented admin/staff boundaries.

Clinic-created bookings do not auto-link a matching patient account, do not infer ownership from email/phone, and do not request WhatsApp delivery. Staff can cancel future confirmed clinic-created bookings with a required short reason. Patient-created cancellation, time-blocking and rebooking instructions remain admin-only. Patients can only access explicitly linked bookings.

### Core validation, booking and time invariants

- Validate all untrusted input at server boundaries (use the existing Zod patterns). Protect server actions/endpoints with correct session type and role. Apply forged-request protection, current abuse limits and private-response cache controls already present; do not remove these. Advanced shared request-abuse infrastructure is tracked separately in M6.
- Keep patient and clinic identities, sessions, auth routes and cookies distinct. A patient session never grants clinic access, even if an email matches a clinic account. Staff PIN login is always rejected. Admin/staff must already exist and be active.
- `AUTH_TEST_MODE=true` only enables `0000` after requesting a code and only in development/test on localhost/loopback. It must be rejected in production and non-loopback origins; it does not create clinic accounts, reset PINs or bypass lockout. It permits patient auto-registration only after successful code verification. Never persist `0000` as a production PIN. `LOCAL_AUTH_EMAIL_PREVIEW=true` (writing generated sign-in codes to `.local/email-preview.log`) is also localhost development/test only. `PATIENT_DEMO_MODE=true` and `PREVIEW_EMAIL_OVERRIDE` are strictly for the synthetic Maple Clinic Vercel Preview demo and must remain isolated from production behavior.
- Protect admin PIN hashes, preserve persistent attempt/lockout checks, and do not weaken login limits. PIN change requires current PIN and admin session and revokes that admin's sessions. PIN-change UI remains future scope unless approved.
- PostgreSQL owns availability. Use clinic-local dates for weekly hours, holiday/special-hours overrides and display; overrides replace that date's weekly schedule, while manual breaks persist when weekly hours are restored. Store appointment instants and occupancy in UTC with the booked timezone/duration/buffer snapshots.
- Lock the singleton doctor row when changing availability/bookings. Enforce non-overlap in PostgreSQL, including buffered appointments and manual blocks. Migration `0003` introduced a SQL-only GiST exclusion constraint: preserve it in every future migration. Its singleton-doctor assumption must be revised before adding doctors.
- Patient/public and receptionist booking paths share scheduling and booking services. Commit appointment, reservation, audit, actor-scoped duplicate-request receipt and enabled integration jobs atomically. Confirm only after commit. A request receipt is replayable for 24 hours and rejected after expiry; retries should return their existing result safely. Failed/abandoned booking sends nothing. A selected slot is never a reservation.
- Patient limit: one non-cancelled patient-created booking per clinic-local day; completed/no-show count; cancelled appointments allow another booking. Clinic/staff-created bookings are exempt.
- Patient cancellation: only own confirmed appointments before start. Ask for at least two hours' notice; under two hours is late, exactly two hours is on time. After two patient cancellations, self-booking waits three hours from the second cancellation; patient may call clinic. Keep history, release occupancy atomically and write one audit event. After start, direct patient to clinic. No patient rescheduling.
- Clinic cancellation: future confirmed visits. Save cancellation, actor/time, short nonclinical reason, optional instruction and optional block of original buffered time atomically. Patient-initiated reason is neutral: “Cancelled at your request”. Staff cancellation reason is required. Suggestions and same-day slot snapshots are informational, never reserved. The cancellation notice includes same-day available slots and a booking link filtered to that date; if none remain, tell patient and allow booking another date. Patient chooses/rebooks independently.
- Reuse established error handling and idempotency. Never silently change existing appointment meaning when settings change.

### Data model and migrations

Inspect `src/db/schema/*.ts` and the actual migration journal before data changes. Current domains include separate Better Auth schemas; `clinic_settings`; one `staff_access` admin/staff record; `doctor_profile`; `weekly_hours` and `day_overrides`; `appointments`; `reservations`; `booking_audit`; `booking_requests`; unified `notifications` (email + WhatsApp); WhatsApp consent and patient links; encrypted WhatsApp conversation/webhook dedupe state; and `maple_demo_verification` for preview demos. Calendar projection/connection code or schema may be partial; verify before building on it.

Migrations are explicit and ordered under `drizzle/`; application startup must not run them. Use separate restricted runtime and migration credentials. Review generated SQL and preserve existing data/constraints. Never use schema push against production. Current journal runs from `0000_auth_foundation` through `0018_drop_local_booking_emails` (which removed the legacy `local_booking_emails` table after notification unification); read exact migration files to confirm current head, since a branch may add work.

Booking contact data uses AES-256-GCM with the dedicated 32-random-byte base64 `BOOKING_DATA_KEY`; keep it stable and backed up. Do not reuse auth secrets. PINs are protected hashes. Conversation content is encrypted and sender identifiers use keyed hashes. Keep patient data minimal; keep clinical records out of scope. Redact provider errors and logs; never print codes, tokens, patient contacts or raw provider payloads.

Notifications are saved in the unified `notifications` table inside the appointment transaction when enabled and dispatched after commit/response via Next.js `after()` (`src/modules/notifications/dispatch.ts`, `delivery.ts`, `events.ts`). Provider calls must remain outside database transactions. A notice failure never rolls back a booking/cancellation. Keep distinct pending/sending/accepted/failed/uncertain/suppressed states, safe retry behavior, deduplication and attempt/error records. Accepted means provider accepted the API request, not delivery. Uncertain sends must not be blindly retried. Email uses Resend behind exact opt-in `EMAIL_DELIVERY_ON=true` (older docs such as `README.md` still contain the legacy `EMAIL_DELIEVERY_ON` spelling and `local_booking_emails` references; trust code and `.env.example`). Real email delivery remains gated on an authorized configured sender/provider; `PREVIEW_EMAIL_OVERRIDE` applies only to `@mapleclinic.example` demo appointments on Vercel Preview.

WhatsApp Phase 1 website consent is optional, appointment-specific, timestamped and withdrawable; only verified recipients with active consent can receive automation. Phase 1 uses a fixed test recipient (`WHATSAPP_TEST_RECIPIENT`); no dynamic production recipient unless a later approved change says otherwise. Conversational WhatsApp booking (`WHATSAPP_CONVERSATION_ENABLED`) uses signature-verified Meta webhooks, a unified Meta Graph client (`meta-client.ts`), message builders (`conversation-messages.ts`), encrypted conversation state, deduplicated Meta message IDs, verified sender-to-patient linking, shared booking/cancellation logic, and fallback handling for unrecognized messages and unsupported media. Keep secrets in environment configuration. Never infer WhatsApp verification from a typed phone number. Provider calls stay post-commit. Verify actual code and active issue before extending; docs may lag.

### Verification and commands

Use `README.md`, `.env.example` and test docs for current commands. Common scripts (confirm availability first):

```sh
pnpm check                # lint, strict TypeScript, unit tests
pnpm test:integration     # isolated disposable real PostgreSQL
pnpm test:e2e             # isolated Next.js + PostgreSQL Playwright flows
pnpm build                # production build
pnpm db:local             # start local embedded PostgreSQL 17 on 127.0.0.1:54329
pnpm db:generate          # generate migration files only
pnpm db:migrate           # explicitly apply reviewed migrations to local DB
pnpm db:migrate:preview   # explicitly apply reviewed migrations to Neon preview DB
pnpm db:bootstrap-admin   # explicit configured bootstrap
```

Run focused checks relevant to the approved slice (and add focused behavior tests when required by the issue), using only synthetic data and the tests' disposable database, and report exact commands and results. Do not connect tests to existing development or production data. Do not print environment secrets. No live provider sends in tests.

### What to do when given a feature request

1. Identify the requested outcome and determine whether it is already implemented or conflicts with approved scope. Inspect current code and git status first.
2. Find the existing GitHub issue/spec and verify acceptance criteria. If none exists, draft concise acceptance criteria and boundaries in the issue before implementation. Do not invent product behavior where the issue or active guidance governs it.
3. Explain the slice and plan, then obtain explicit owner approval before implementation unless this exact scope was already approved. Continue useful read-only discovery while waiting.
4. Implement end to end through UI, route, domain service and persistence as needed, preserving authorization and transactions. Add focused tests only when requested/required by the issue.
5. Review the diff for scope, secrets, migration correctness, stale docs and unrelated edits. Run only authorized relevant checks. Summarize changed files, key behavior, actual verification, and unresolved limitations. Prepare PR details with file purposes and logic needing review.

Never claim a feature, merge, migration, provider send or test succeeded unless you verified it. If a doc conflicts with code or `AGENTS.md`, state the discrepancy and follow current owner instructions; surface meaningful uncertainty rather than silently treating stale docs as facts.

---

## End of prompt
