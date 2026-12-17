# Nuvortiq Smart Booking — Solution Architecture & Technical Handover

> **A native, WhatsApp-first appointment booking and clinic scheduling platform for independent specialist clinics.**

| Field | Details |
| :--- | :--- |
| **Document Type** | Solution Architecture & Technical Handover (Phase 1 Platform) |
| **Prepared for** | Architecture Reference, Engineering Peers & Prospective Clinic Stakeholders |
| **Prepared by** | Prashant Sahni |
| **Stack** | Next.js (App Router, TypeScript) · Vercel · Neon PostgreSQL (Drizzle ORM) · Better Auth · Meta WhatsApp Cloud API · Resend |
| **Date** | December 2026 |

---

> [!IMPORTANT]
> **Document purpose** — Explain the Phase 1 objectives, production architecture, scheduling and notification orchestration, data model, PII protection, security and operational boundaries, engineering verification standards, and phased roadmap for **Nuvortiq Smart Booking**.
>
> **Important boundary** — This document covers the unified **Phase 1 platform** for **one clinic, one branch, and one doctor**, including frictionless web booking, 24/7 WhatsApp conversational booking, clinic/staff agenda management, multiple visit types, and automated 24h/2h reminders. Multi-clinic/multi-doctor SaaS tenancy, clinical records/EHR, online payments/deposits, and Google Calendar sync are explicitly deferred to later phases. Live clinic onboarding still requires clinic-specific domain verification (Resend), Meta WhatsApp Business sender/template approval, and production environment configuration.

---

### Document Build Progress

- [x] **Part 1 — Cover, Objectives, Executive Summary, PII Posture & Problem Framing** *(Sections 1–2 — Updated)*
- [x] **Part 2 — Target Platform Architecture & Core Workflows** *(Sections 3–4)*
- [ ] **Part 3 — Data Model, Domain Rules, Security & Operational Boundaries** *(Sections 5–6)*
- [ ] **Part 4 — Engineering Readiness, Roadmap, Implementation Mapping & Handover** *(Sections 7–10)*

---

## 1. Executive Summary & Objectives

Independent solo specialist clinics (typically 1 doctor and 1–2 front-desk staff—such as dermatologists, dentists, physiotherapists, and therapists) still manage appointments across disconnected phone calls, manual WhatsApp chats, paper or spreadsheet diaries, or marketplace directories. This fragmentation drives preventable patient no-shows, crowded waiting rooms, frequent front-desk interruptions, after-hours booking drop-off, occasional double-bookings, and loss of brand and patient-list ownership.

### Core Objectives

1. **Patient & Clinical Experience Objective:** Give patients transparent visibility into live clinic hours and doctor availability so they can book or manage visits with zero hassle, arrive to predictable waiting times, reach a human receptionist by phone whenever needed, and have a clear, safe path for post-treatment follow-up.
2. **Clinic Operational Objective:** Eliminate double-bookings and cut no-shows by unifying web booking, 24/7 WhatsApp chat, and front-desk scheduling on one conflict-proof engine with automated 24h/2h reminders and smart cancellation backfill.
3. **Privacy & PII Minimization Objective:** Collect only the minimum operational contact PII required to schedule and confirm a visit—strictly excluding clinical/medical records (PHI)—and protect all patient contact data through application-layer encryption, strict role separation, and redacted logging.

**Proposed response:** **Nuvortiq Smart Booking**—a native, branded appointment booking platform built around a single transactional PostgreSQL scheduling engine. It unifies frictionless web booking, a 24/7 conversational WhatsApp booking assistant, a role-scoped doctor and receptionist workspace, configurable visit types, and automated pre-visit reminders and cancellation backfill—without EHR bloat or competitor ads.

| Capability | Business outcome |
| :--- | :--- |
| **Unified multi-channel booking** | Patients book via a frictionless branded web page or 24/7 WhatsApp chat, while staff book callers and walk-ins on the same engine—capturing after-hours demand with zero double-bookings. |
| **Multiple visit types & dynamic slots** | Supports distinct consultation durations and optional display fee labels (e.g., *New Consultation 30m*, *Follow-up 15m*, *Procedure 45m*) with automatic 15-minute start-grid alignment against clinic hours, overrides, and breaks—reducing clinic delays and waiting times. |
| **Automated reminders & smart cancellations** | Automated 24-hour and 2-hour WhatsApp and email reminders cut patient no-shows; doctor cancellations release or block time atomically and notify patients with live same-day open slots and a direct rebooking link. |
| **Clinic workspace & strict role boundaries** | Separate patient and clinic authentication (doctor 4-digit PIN, staff email OTP) lets the doctor control hours, breaks, staff access, and policies while keeping receptionists scoped to safe daily operations. |
| **PII minimization, reliability & auditability** | Strict operational-data-only boundary (no clinical records), AES-256-GCM encrypted patient contacts, explicit appointment-scoped WhatsApp consent, database-enforced non-overlap, and observable post-commit notification states. |

### PII & Data Minimization Posture (At a Glance)

| Data Category | Policy in Nuvortiq Smart Booking |
| :--- | :--- |
| **Collected Operational PII (Minimal)** | Patient name, phone number (E.164 when WhatsApp is requested), optional/login email address, appointment date/time/visit type, and explicit consent/audit timestamps. |
| **Deliberately Excluded (No Clinical PHI)** | No symptoms, diagnoses, medical history, clinical notes, prescriptions, lab reports, or payment card data. Cancellation reasons are restricted to short, **nonclinical** operational text (e.g., *"Doctor unavailable"*). |
| **Protection Controls** | Booking contact payloads (`name`, `email`, `phone`) are encrypted at the application layer with **AES-256-GCM** using a dedicated `BOOKING_DATA_KEY` bound to each `appointment.id` via AAD. WhatsApp conversation state is encrypted and indexed only by a keyed phone hash. Patient contacts, tokens, and OTPs are redacted from logs and error outputs; bookings are never searchable by unauthenticated phone or reference lookup. |

---

## 2. Problem Framing, Doctor/Patient Perspective & Scope

The platform resolves four interconnected operational challenges common to solo specialist clinics:

1. **Preventable patient no-shows** — Without timely, automated pre-visit reminders on the channels patients actually read (WhatsApp and email), missed visits directly erode high-value specialist chair time.
2. **Fragmented, after-hours booking chaos** — Handling appointments over live phone calls and unguided WhatsApp threads interrupts front-desk staff during clinic hours and loses patients who attempt to book evenings or weekends.
3. **Scheduling conflicts & unpredictable waiting times** — Manual calendars struggle with mixed visit lengths, consultation buffers, doctor breaks, and last-minute schedule changes—causing double-bookings, clinic overrun, crowded waiting rooms, and slow manual rebooking phone tag.
4. **Marketplace leakage & EHR bloat** — Third-party healthcare directories promote competing doctors alongside the clinic's profile, while full EHR suites introduce clinical charting, billing, and licensing overhead that solo practices do not want for scheduling.

### The Doctor & Patient Experience Perspective

Designing from a doctor's chair—not just a software spec—sets four non-negotiable patient-experience principles:

- **Live clinic hours & clear doctor availability:** Patients immediately see real clinic operating hours, date-specific holiday/special-hours overrides, and real-time open slots (with taken times visibly marked **Unavailable** rather than silently disappearing). Patients never have to guess whether the doctor is available.
- **Zero booking hassle & lower waiting time:** Patients pick a visit type, select an open time, and confirm in seconds via web or WhatsApp—with no mandatory pre-booking OTP wall and no phone tag. Right-sized visit durations (e.g., 15m follow-up vs. 30m consult vs. 45m procedure) plus configurable buffers help the doctor stay on schedule and minimize waiting-room delays.
- **Direct reception call-connect whenever needed:** Automation must never trap a patient. Whenever a date is fully booked, a patient is past the self-cancellation window or cooldown, a patient sends an unrecognized WhatsApp message, or someone simply prefers to speak to a person, the platform surfaces the clinic's **direct reception phone number** so a human receptionist can help immediately.
- **Post-treatment follow-up (*"After treatment, if the patient needs to talk to the doctor, then what?"*):**
  - **Structured follow-up path:** Clinics configure a dedicated **Follow-up Visit** type (for example, *Post-Treatment Follow-up — 15 min*, optionally displaying *"Complimentary within 7 days"* via the fee label) so returning patients can book a proper slot in seconds via web or WhatsApp.
  - **Urgent / human escalation path:** Every booking confirmation, reminder, and manage-booking page includes the clinic's direct reception contact so patients with urgent post-procedure concerns reach reception immediately for human triage or a doctor callback.
  - **Intentional clinical safety boundary:** Nuvortiq deliberately does **not** act as an open-ended medical chat inbox or AI clinical responder. Post-treatment clinical advice must happen through qualified human triage (reception callback or a scheduled follow-up consultation), never through automated replies or unmonitored chat threads.

### Phase 1 Scope Boundary

| In Scope (Phase 1 Platform) | Out of Scope (Deferred to Phase 2 / 3) |
| :--- | :--- |
| Single clinic, single branch, single doctor | Multi-clinic / multi-doctor SaaS tenancy & tenant RLS |
| Frictionless guest & account-linked web booking (`/book`) | Full EHR, clinical charting, prescriptions, or insurance billing |
| 24/7 WhatsApp conversational booking & cancellation | Open-ended clinical messaging / telemedicine chat |
| Multiple configurable visit types & display fee labels | Online consultation payments, deposits, or checkout (Phase 3) |
| Protected doctor & receptionist workspace (`/admin`) | Google Calendar sync (Phase 2) |
| Automated confirmations, cancellation backfill & 24h/2h reminders | Auto Google Review requests & cancellation waitlist (Phase 2–3) |

### Initial Assumptions to Validate with Each Clinic

> [!NOTE]
> Resolve these onboarding discovery items before provisioning a live clinic deployment.

- What are the clinic's exact timezone, weekly opening intervals, visit types (names, durations, optional display fee labels), appointment buffers, booking lead time, and booking horizon?
- How does the clinic prefer to handle post-treatment follow-up queries—via a dedicated Follow-up visit type (e.g., 7-day complimentary check-in), a reception callback protocol, or an external clinical channel?
- Does the clinic already own a verified Meta WhatsApp Business Account, dedicated sender phone number, and approved utility templates (confirmations, cancellations, 24h/2h reminders), or will onboarding provision them?
- Which verified clinic domain and sender address (`EMAIL_FROM`) will power Resend transactional emails (confirmations, reminders, cancellations, and staff login codes)?
- Do the default patient cancellation rules (2-hour late-cancellation threshold, 3-hour cooldown after two cancellations, no online fees) align with the clinic's front-desk policy?
- What local data-privacy notices, patient PII retention period, consent wording, and database hosting region apply in the clinic's jurisdiction?
- Who owns operational handoff (the doctor/admin for initial PIN bootstrap and staff access; front-desk staff for monitoring failed or uncertain notification retries)?

---

## 3. Target Platform Architecture

Nuvortiq Smart Booking uses a **modular monolith** architecture built with **Next.js (App Router, strict TypeScript)** on **Vercel**, backed by **Neon Serverless PostgreSQL** via **Drizzle ORM/Kit**, with **Meta WhatsApp Cloud API** and **Resend** as external messaging adapters. Separating presentation, edge validation, domain modules, transactional persistence, and post-commit external delivery keeps operations simple for a solo clinic while enforcing strict concurrency and security boundaries.

```mermaid
flowchart TB
    subgraph CHANNELS["1. Experience & Intake Channels"]
        WEB["Patient Web Portal (/book, /appointments)<br/>Guest booking, manage link & optional OTP history"]
        WA_IN["WhatsApp Chat Assistant<br/>24/7 conversational booking, cancel & reminder replies"]
        ADMIN_UI["Clinic Workspace (/admin)<br/>Doctor calendar, settings, visit types, staff & daily agenda"]
        CRON["Vercel Cron Scheduler<br/>Periodic trigger for 24h & 2h pre-visit reminders"]
    end

    subgraph EDGE["2. Edge, Auth & API Boundary (Next.js App Router on Vercel)"]
        AUTH["Separate Auth Boundaries (Better Auth)<br/>Patient OTP & Signed Manage Tokens | Staff OTP | Admin 4-Digit PIN"]
        VALID["Input Validation & Request Guards<br/>Zod schemas, HMAC-SHA256 Meta webhook verification, origin & abuse guards"]
        ROUTES["Thin HTTP Route Adapters (/api/patient, /api/admin, /api/webhooks, /api/cron)"]
    end

    subgraph DOMAIN["3. Modular Domain Core (src/modules/)"]
        M_ID["identity & staff<br/>Live DB sessions, PIN lockout, instant revoke"]
        M_CL["clinic & scheduling<br/>Visit types, 15-min slot grid, overrides, breaks"]
        M_BK["booking (Shared Engine)<br/>Atomic lock, policy checks, idempotency, reschedule"]
        M_NT["notifications<br/>Consent checks, E.164 validation, templates, retry state"]
    end

    subgraph DATA["4. Transactional Data Foundation (Neon PostgreSQL + Drizzle)"]
        DB_AUTH["Isolated Auth Schemas<br/>patient_auth.* | staff_auth.* & staff_access"]
        DB_SCHED["Scheduling & Occupancy<br/>clinic_settings, visit_types, weekly_hours, day_overrides, reservations (GiST)"]
        DB_BOOK["Booking & Audit<br/>appointments (AES-256-GCM contacts), booking_audit, booking_requests"]
        DB_NOTIF["Messaging & Conversation State<br/>notifications, whatsapp_consents, whatsapp_conversations (encrypted)"]
    end

    subgraph EXT["5. External Messaging Providers (Strictly Post-Commit)"]
        META["Meta WhatsApp Cloud API<br/>Dynamic E.164 delivery & approved utility templates"]
        RESEND["Resend Email API<br/>Transactional confirmations, reminders, cancellations & OTPs"]
    end

    WEB --> EDGE
    WA_IN --> EDGE
    ADMIN_UI --> EDGE
    CRON --> EDGE

    EDGE --> M_ID
    EDGE --> M_CL
    EDGE --> M_BK
    EDGE --> M_NT

    M_ID --> DB_AUTH
    M_CL --> DB_SCHED
    M_BK --> DB_SCHED
    M_BK --> DB_BOOK
    M_BK --> DB_NOTIF
    M_NT --> DB_NOTIF
    M_NT --> DB_BOOK

    M_NT -. "Post-commit via Next.js after() & Cron" .-> META
    M_NT -. "Post-commit via Next.js after() & Cron" .-> RESEND
```

### Architecture Interpretation

- **Single authoritative scheduling engine:** Web booking (`/book`), WhatsApp conversational booking, and receptionist booking (`/admin/book`) all execute through the exact same `scheduling` and `booking` domain services—preventing channel-specific rule drift.
- **PostgreSQL owns availability and concurrency:** Browsing slots or filling forms never reserves time. Only an explicit confirmation acquires the doctor row lock, passes PostgreSQL's GiST exclusion constraint, and commits occupancy, audit, idempotency receipt, and notification intent atomically.
- **API routes stay thin:** Route handlers under `src/app/api/**` handle HTTP parsing, session/signature checks, and status mapping; all business invariants live inside server-side domain modules (`src/modules/*`).
- **Strict identity isolation:** Patient and clinic identities live in separate PostgreSQL auth schemas (`patient_auth` vs. `staff_auth`), with separate Better Auth instances, secrets, and cookies. Cookie session caching is permanently disabled so staff deactivation takes effect on the very next request.
- **Provider calls stay strictly outside database transactions:** Immediate confirmations and cancellations dispatch post-response via Next.js `after()`; time-delayed 24h and 2h reminders are swept by a durable Vercel Cron trigger querying persisted PostgreSQL notification schedules. A provider outage never rolls back a saved booking or cancellation.
- **Cross-cutting privacy and safety:** Application-layer AES-256-GCM encryption (`BOOKING_DATA_KEY`), keyed phone hashing for WhatsApp lookup, redacted logs, and explicit human reception fallback apply across every channel.

### Production Stack & Service Mapping

| Concern | Production Capability | Purpose / Operational Caveat |
| :--- | :--- | :--- |
| **Web & API hosting** | Vercel (Next.js App Router, strict TypeScript, Tailwind CSS, shadcn/ui) | Managed TLS, serverless runtime, preview environments, and `after()` post-response execution. `after()` is best-effort on abrupt runtime shutdown, so persisted `pending` notifications remain safely retryable from the staff agenda or sweep job. |
| **Operational database** | Neon Serverless PostgreSQL 17 + Drizzle ORM / Drizzle Kit | Authoritative store for scheduling, bookings, auth, audit, and notifications. Explicit SQL migrations under `drizzle/` (never run at app startup); separate restricted runtime and migration database credentials. |
| **Authentication & access** | Better Auth (Drizzle adapter + Email OTP plugin) + custom Admin 4-digit PIN plugin + signed guest manage links | Separate patient and clinic auth instances (`cookieCache: false`). Admin uses 4-digit PIN with persistent 5-attempt / 15-minute lockout; staff use email OTP only; guests receive a scoped private manage/cancel link. |
| **WhatsApp channel** | Meta WhatsApp Cloud API (Graph API + signed webhooks) | Powers 24/7 conversational booking/cancellation, dynamic E.164 confirmations, cancellation backfill templates, and 24h/2h reminders (with Confirm/Cancel quick replies). Requires verified sender number, permanent token monitoring, and approved Meta utility templates. |
| **Email channel** | Resend Transactional Email API | Sends booking confirmations, 24h/2h reminders, cancellation/reschedule notices, and patient/staff OTP login codes. Requires verified clinic sending domain (`EMAIL_FROM`). Provider acceptance does not prove inbox delivery. |
| **Scheduled reminders** | Vercel Cron + PostgreSQL-backed notification schedule | Executes durable periodic sweeps to claim and dispatch due 24h and 2h pre-visit reminders safely without duplicate sends or long-lived in-memory timers. |
| **Security & PII protection** | Node `crypto` AES-256-GCM (`BOOKING_DATA_KEY`), HMAC-SHA256 webhook checks, Zod boundary validation | Application-layer encryption for patient contacts and WhatsApp state; `BOOKING_DATA_KEY` must be stored securely and backed up independently of auth secrets. Shared edge rate-limiting/abuse hardening is tracked as a pre-launch operational check. |

---

## 4. Booking, Cancellation & Notification Orchestration

Every appointment mutation—whether initiated from `/book`, WhatsApp chat, or `/admin`—follows a deterministic pipeline: **intake & validation → live availability & policy check → locked PostgreSQL atomic commit → post-commit notification & reminder orchestration**.

```mermaid
flowchart LR
    S1["01 INTAKE<br/>Web Guest/Account,<br/>WhatsApp Webhook,<br/>or Receptionist"]
    S2["02 VALIDATE & CHECK<br/>Visit type, 15-min grid,<br/>hours/overrides/breaks,<br/>limits & E.164 format"]
    S3["03 ATOMIC DB COMMIT<br/>Lock doctor row (FOR UPDATE)<br/>GiST reservation insert<br/>Encrypted appointment + Audit<br/>24h Receipt + Notification rows"]
    S4["04 POST-COMMIT DISPATCH<br/>Immediate: Next.js after()<br/>24h & 2h: Vercel Cron sweep<br/>Meta WhatsApp + Resend"]

    S1 --> S2 --> S3 --> S4

    S3 --> PA["PATH A: Committed<br/>Return confirmed receipt &<br/>manage link; dispatch notices"]
    S2 --> PB["PATH B: Conflict / Policy Guard<br/>Slot taken (409), visit type inactive,<br/>or cooldown active → Show live alternatives<br/>+ Reception phone number"]
    S4 --> PC["PATH C: Provider Failure / Uncertain<br/>Booking stays committed;<br/>mark failed/uncertain in notifications;<br/>surface safe retry in Staff Agenda"]
```

### Core Orchestrated Workflows

| Workflow | Entry Channels | Atomic Transactional Guarantee | Control & Policy Boundary |
| :--- | :--- | :--- | :--- |
| **Appointment booking** | Patient Web (`/book` guest or signed-in), WhatsApp Chat, Receptionist (`/admin/book`) | Locks `doctor_profile (id = 1) FOR UPDATE`, verifies active `visit_type`, inserts buffered UTC `reservations` (protected by GiST `reservation_no_overlap`), saves encrypted `appointments` with snapshotted `visit_type_name` & `duration_minutes`, writes `booking_audit`, 24h `booking_requests` receipt, and queues confirmation + 24h/2h reminder rows together. | Browsing never reserves time. Patient self-booking enforces max 1 non-cancelled visit per clinic-local day and cooldown rules; clinic/staff bookings are exempt and never auto-link patient accounts. |
| **Doctor / staff cancellation with backfill** | Clinic Agenda (`/admin/appointments`) | Under doctor lock: updates appointment to `cancelled`, records actor + required short nonclinical reason, releases buffered reservation OR converts it to a manual doctor `block` (admin-only), snapshots currently open same-day slots fitting that visit's duration, and commits cancellation notification rows + cancels pending reminders. | Staff can cancel future confirmed *clinic-created* visits only. Admin retains cancellation of *patient-created* visits, time-blocking, and rebooking instructions. Same-day suggested slots are strictly informational (never reserved). |
| **Patient self-cancellation** | Manage link, `/appointments`, or WhatsApp Chat (*"Cancel appointment"*) | Under doctor lock: verifies ownership (session, signed manage token, or verified WhatsApp link), verifies visit has not started, classifies `< 2h` as `late` (`>= 2h` on time), releases occupancy, suppresses pending reminders, writes audit, and queues neutral *"Cancelled at your request"* confirmation. | After 2 patient cancellations, self-booking enforces a 3-hour cooldown (with clinic phone shown for urgent help). After start time, self-cancellation is blocked and patients are directed to call reception. |
| **Staff rescheduling & visit status** | Clinic Agenda (`/admin/appointments`) | Atomic reschedule moves the reservation to the new UTC buffered window under doctor lock (preserving the original booking if the new slot fails), updates `appointments`, recalculates/replaces 24h & 2h reminders, and queues reschedule notices. Status updates transition visits to `completed` or `no_show` with audit logging. | Patients do not reschedule in-place; they cancel and book a fresh slot so availability is always re-verified cleanly. |
| **Automated 24h & 2h reminders** | Durable Vercel Cron sweep | Claims due `pending` reminder rows (`scheduled_for <= now()`), re-verifies that the appointment is still `confirmed`, has not started, and (for WhatsApp) still has active non-withdrawn consent before calling Meta/Resend. | Supports optional WhatsApp **Confirm / Cancel** quick replies routed back through the signed webhook to update attendance acknowledgment or trigger standard patient cancellation. |
| **WhatsApp conversational booking** | Signed Meta Webhook (`POST /api/webhooks/whatsapp`) | Deduplicates incoming Meta `wamid` in `whatsapp_webhook_messages`, maintains encrypted state machine (`SELECTING_VISIT_TYPE` → date → slot → details → consent → confirm), and commits through the exact same shared booking service. | Validates `X-Hub-Signature-256` HMAC on raw request body before processing. Unrecognized messages, unsupported media, or clinical questions gracefully return menu guidance plus the clinic's reception phone number. |

### Failure and Safe-Stop Behaviour

- **Concurrent double-booking race (`23P01`):** If two channels attempt to book overlapping buffered windows at the exact same millisecond, pessimistic row locking (`FOR UPDATE`) serializes the writers and PostgreSQL's GiST exclusion constraint guarantees zero overlap. The second request cleanly receives `409 SLOT_UNAVAILABLE` and prompts the user to pick another live slot.
- **Duplicate submission / lost mobile response:** Actor-scoped idempotency keys (`booking_requests`, valid for 24 hours and bound to visit type + slot + consent payload) safely return the original confirmed receipt on retry without creating a second booking or double-sending notifications. Expired keys are rejected.
- **Invalid or unconsented WhatsApp recipient:** WhatsApp confirmations and reminders require explicit, non-withdrawn appointment consent and a valid E.164 phone number (`+countrycode`, 7–15 digits). Missing consent suppresses dispatch; an invalid recipient marks the notification non-retryable `failed (INVALID_WHATSAPP_RECIPIENT)` without calling Meta.
- **Provider outages, rate limits & uncertain outcomes:**
  - A Resend or Meta failure **never** rolls back a committed booking or cancellation.
  - Explicit transient rate-limit rejections (e.g., HTTP `429`) allow bounded retries (up to 3 total attempts).
  - Network timeouts, `5xx` errors, malformed responses, or interrupted sends transition to **`uncertain`**—and are **never automatically resent**, because external providers do not guarantee exactly-once delivery. Staff see distinct `pending / accepted / failed / uncertain / suppressed` badges in `/admin/appointments`, with safe manual retry enabled only for `pending` or definite `failed` rows.
- **Abrupt post-response shutdown:** Because Next.js `after()` is not an indestructible queue worker, an abrupt serverless termination leaves the persisted notification row in `pending` (or `sending` past lease timeout), where the periodic sweep or staff retry safely recovers it.
- **Expired Meta access token:** The clinic workspace surfaces a proactive admin warning banner whenever WhatsApp token health fails or expires, preventing silent message blackouts.
- **Non-production safety guard (fail closed):** If `WHATSAPP_TEST_RECIPIENT` is set in dev/preview, all WhatsApp sends redirect safely to that test number; if accidentally configured in production, the config parser fails closed to prevent misrouted patient messages. Similarly, `AUTH_TEST_MODE=true` (`0000`) and local email preview logs are hard-rejected outside loopback development/test.

---

## Upcoming Sections *(To Be Drafted Next)*

- **5. Data Model & Domain Governance** *(Part 3)*
- **6. Security, Privacy & Operational Boundaries** *(Part 3)*
- **7. Engineering, Verification & Operational Readiness** *(Part 4)*
- **8. Phased Product Roadmap (Phase 1–3)** *(Part 4)*
- **9. System Capability Mapping & Operational Disclosures** *(Part 4)*
- **10. Open Decisions, Runbook & Handover Checklist** *(Part 4)*
