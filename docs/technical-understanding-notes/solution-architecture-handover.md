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
> **Document purpose** — Define the Phase 1 objectives, production architecture, scheduling and notification orchestration, data model, PII protection, operational boundaries, verification standards, and phased roadmap for **Nuvortiq Smart Booking**.
>
> **Important boundary** — Covers the unified **Phase 1 platform** for **one clinic, one branch, and one doctor**: frictionless web booking, 24/7 WhatsApp booking/cancellation, doctor/staff workspace, multiple visit types, and automated 24h/2h reminders. Multi-clinic/multi-doctor tenancy, EHR/clinical records, online payments, and Google Calendar sync belong to later phases. Live clinic onboarding requires verified Resend sender domain, Meta WhatsApp Business sender/template approval, and production environment secrets.

---

## 1. Executive Summary & Objectives

Independent solo specialist clinics (1 doctor + 1–2 front-desk staff) typically manage appointments through disconnected phone calls, manual WhatsApp chats, paper/spreadsheet diaries, or marketplace directories. This drives preventable no-shows, unpredictable waiting times, front-desk interruptions, after-hours booking loss, scheduling conflicts, and loss of brand and patient ownership.

### Core Objectives
1. **Patient & clinical experience:** Give patients live visibility into clinic hours and doctor availability, frictionless self-booking, predictable waiting times via right-sized visit slots, direct reception call-connect whenever needed, and a clear post-treatment follow-up path.
2. **Clinic operations:** Unify web, WhatsApp, and front-desk booking on one conflict-proof PostgreSQL engine with automated 24h/2h reminders and smart cancellation backfill.
3. **Privacy & PII minimization:** Store only minimal operational booking PII—with no clinical records or treatment information stored—protected by application-layer AES-256-GCM encryption, isolated auth schemas, and redacted logging.

**Proposed response:** **Nuvortiq Smart Booking**—a branded, native scheduling platform uniting frictionless web booking, a 24/7 WhatsApp conversational assistant, and a protected clinic workspace on a single transactional PostgreSQL core.

| Capability | Business outcome |
| :--- | :--- |
| **Unified multi-channel booking** | Web `/book`, 24/7 WhatsApp chat, and front-desk `/admin/book` share one engine—capturing after-hours demand with zero double-bookings. |
| **Multiple visit types & dynamic slots** | Distinct durations and optional fee labels (*New Consult 30m*, *Follow-up 15m*, *Procedure 45m*) aligned on a 15-minute start grid reduce clinic overruns and waiting times. |
| **Automated reminders & backfill** | Durable 24h and 2h WhatsApp/email reminders reduce no-shows; doctor cancellations notify patients with live same-day open slots and a direct rebooking link. |
| **Clinic workspace & role boundaries** | Separate patient/clinic auth (admin 4-digit PIN, staff email OTP) keeps doctor policies protected and receptionists scoped to safe daily operations. |
| **PII minimization & auditability** | No clinical records or treatment information stored; AES-256-GCM encrypted contacts, explicit withdrawable WhatsApp consent, 24h idempotent receipts, and tracked post-commit delivery states. |

---

## 2. Problem Framing, Doctor/Patient Perspective & Scope

The platform resolves four operational failures in solo specialist practices:
1. **Preventable no-shows** — Missed appointments directly erode specialist chair time when automated WhatsApp/email reminders are absent.
2. **After-hours & phone chaos** — Live calls and manual WhatsApp threads interrupt reception and lose evening/weekend bookings.
3. **Scheduling conflicts & waiting-room delays** — Mixed visit durations, buffers, breaks, and cancellations cause double-bookings, clinic overrun, and manual rebooking phone tag.
4. **Marketplace leakage & EHR bloat** — Aggregator directories show competing doctors; full EHR suites add unwanted clinical charting overhead.

### Doctor & Patient Experience Principles
- **Transparent clinic hours & live availability:** Patients immediately see clinic hours, holiday/special-hours overrides, and real-time open slots (occupied times appear as **Unavailable**, never silently omitted).
- **Zero hassle & lower waiting time:** Guest web booking and WhatsApp chat confirm in seconds without a pre-booking OTP wall; per-visit-type durations and buffers keep consultations on schedule.
- **Direct reception call-connect:** Automation never traps a patient. Full dates, cancellation cutoffs/cooldowns, unrecognized WhatsApp inputs, or urgent requests immediately surface the clinic's direct reception phone number.
- **Post-treatment follow-up boundary:** Returning patients book a configured **Follow-up Visit** type (e.g., *15 min — Free within 7 days*) or call reception via the contact details on every confirmation and manage link. Nuvortiq intentionally excludes open-ended clinical chat or automated medical advice; clinical triage stays human.

### PII & Data Minimization Posture

| Category | Policy |
| :--- | :--- |
| **Collected operational PII** | Patient name, phone (E.164 when WhatsApp is requested), optional/login email, visit date/time/type, and consent/audit timestamps. |
| **No clinical records or treatment information stored** | No symptoms, diagnoses, prescriptions, medical history, lab files, or payment card numbers. Cancellation reasons are short **nonclinical** text only. |
| **Protection controls** | Contact payloads (`name`, `email`, `phone`) encrypted with **AES-256-GCM** (`BOOKING_DATA_KEY` + `appointment.id` AAD). WhatsApp state encrypted and indexed by keyed phone hash. Contacts, tokens, and OTPs redacted from logs; no unauthenticated phone/reference lookup. |

### Phase 1 Scope & Clinic Onboarding Assumptions

| In Scope (Phase 1) | Out of Scope (Phase 2 / 3) |
| :--- | :--- |
| One clinic, one branch, one doctor | Multi-clinic / multi-doctor SaaS tenancy |
| Frictionless guest + account web booking (`/book`) | EHR, clinical notes, prescriptions, insurance billing |
| 24/7 WhatsApp booking, cancellation & reminders | Open-ended clinical messaging / telemedicine chat |
| Multiple visit types + display fee labels | Online deposits / consultation payments (Phase 3) |
| Doctor/staff workspace, agenda, reschedule & status | Google Calendar sync & Google Review automation (Phase 2) |

**Onboarding assumptions to validate per clinic:**
- Clinic timezone, weekly opening intervals, visit types (names, durations, optional fee labels), buffers, lead time, and booking horizon.
- Post-treatment follow-up protocol (dedicated Follow-up visit type vs. reception callback workflow).
- Meta WhatsApp Business Account, dedicated sender phone ID, and approved utility templates (confirmations, cancellations, 24h/2h reminders).
- Verified clinic email domain and `EMAIL_FROM` sender in Resend.
- Patient cancellation policy fit (defaults: 2h late-cancel cutoff, 3h cooldown after 2 cancellations, no online fees).
- Jurisdiction-specific privacy notice, PII retention schedule, and database hosting region.

---

## 3. Target Platform Architecture

Nuvortiq Smart Booking is a **modular monolith** built with **Next.js (App Router, strict TypeScript)** on **Vercel**, backed by **Neon Serverless PostgreSQL** via **Drizzle ORM/Kit**, with **Meta WhatsApp Cloud API** and **Resend** as post-commit external adapters.

```mermaid
flowchart TB
    subgraph CHANNELS["1. Experience & Intake Channels"]
        WEB["Patient Web Portal (/book, /appointments)<br/>Guest booking, manage link & OTP history"]
        WA_IN["WhatsApp Chat Assistant<br/>24/7 conversational booking, cancel & reminder replies"]
        ADMIN_UI["Clinic Workspace (/admin)<br/>Calendar, settings, visit types, staff & agenda"]
        CRON["Vercel Cron Scheduler<br/>Periodic sweep for 24h & 2h reminders"]
    end

    subgraph EDGE["2. Edge, Auth & API Boundary (Next.js App Router on Vercel)"]
        AUTH["Separate Auth Boundaries (Better Auth)<br/>Patient OTP & Signed Manage Tokens | Staff OTP | Admin PIN"]
        VALID["Validation & Guards<br/>Zod schemas, HMAC-SHA256 webhook check, origin guards"]
        ROUTES["Thin HTTP Adapters (/api/patient, /api/admin, /api/webhooks, /api/cron)"]
    end

    subgraph DOMAIN["3. Modular Domain Core (src/modules/)"]
        M_ID["identity & staff<br/>Live DB sessions, PIN lockout, instant revoke"]
        M_CL["clinic & scheduling<br/>Visit types, 15-min grid, overrides, breaks"]
        M_BK["booking (Shared Engine)<br/>Doctor lock, GiST check, idempotency, reschedule"]
        M_NT["notifications<br/>Consent, E.164 check, templates, retry state"]
    end

    subgraph DATA["4. Transactional Data Foundation (Neon PostgreSQL + Drizzle)"]
        DB_AUTH["Isolated Auth Schemas<br/>patient_auth.* | staff_auth.* & staff_access"]
        DB_SCHED["Scheduling & Occupancy<br/>clinic_settings, visit_types, weekly_hours, day_overrides, reservations (GiST)"]
        DB_BOOK["Booking & Audit<br/>appointments (AES-256-GCM), booking_audit, booking_requests"]
        DB_NOTIF["Messaging & Chat State<br/>notifications, whatsapp_consents, whatsapp_conversations"]
    end

    subgraph EXT["5. External Providers (Strictly Post-Commit)"]
        META["Meta WhatsApp Cloud API<br/>Dynamic E.164 delivery & utility templates"]
        RESEND["Resend Email API<br/>Confirmations, reminders, cancellations & OTPs"]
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

    M_NT -. "Post-commit via after() & Cron" .-> META
    M_NT -. "Post-commit via after() & Cron" .-> RESEND
```

### Architecture Interpretation
- **One scheduling engine across all channels:** Web, WhatsApp, and reception execute identical `scheduling` and `booking` services—eliminating rule drift.
- **PostgreSQL owns availability:** Viewing slots creates no hold; only explicit confirmation acquires the doctor row lock, validates availability, and commits occupancy, audit, receipt, and notification rows atomically. PostgreSQL's GiST exclusion constraint independently prevents overlapping reservations.
- **Thin API adapters:** Route handlers validate input and auth; domain invariants stay inside `src/modules/*`.
- **Isolated auth & zero cookie caching:** `patient_auth` and `staff_auth` use separate Better Auth instances, secrets, and cookies with `cookieCache: false` for immediate staff revocation.
- **Post-commit external I/O:** Confirmations/cancellations dispatch via Next.js `after()`; 24h/2h reminders run via Vercel Cron over persisted PostgreSQL rows. Messaging outages never roll back bookings.

### Production Stack Mapping

| Concern | Production Capability | Purpose / Operational Caveat |
| :--- | :--- | :--- |
| **Web & API runtime** | Vercel (Next.js App Router, TypeScript, Tailwind, shadcn/ui) | Managed TLS, serverless scaling, and `after()` post-response execution. `after()` is best-effort on abrupt shutdown; pending rows recover via Cron or staff retry. |
| **Operational database** | Neon Serverless PostgreSQL 17 + Drizzle ORM / Drizzle Kit | Single source of truth for scheduling, bookings, auth, audit, and notifications. Explicit reviewed SQL migrations (`drizzle/`); separate migration and runtime DB roles. |
| **Auth & access** | Better Auth (Email OTP) + Admin 4-digit PIN plugin + signed guest manage links | `cookieCache: false` live DB checks. Admin PIN has persistent 5-attempt / 15-min lockout; staff use email OTP only; guests receive scoped manage/cancel links. |
| **WhatsApp messaging** | Meta WhatsApp Cloud API + HMAC-SHA256 webhooks | 24/7 conversational booking/cancel, dynamic E.164 confirmations, cancellation backfill, and 24h/2h reminders. Requires verified sender, token monitoring, and approved templates. |
| **Email messaging** | Resend Transactional API | Confirmations, reminders, cancellations, reschedules, and OTPs. Requires verified `EMAIL_FROM` domain. API acceptance does not prove inbox delivery. |
| **Scheduled reminders** | Vercel Cron + PostgreSQL notification rows | Durable periodic sweep claiming due 24h and 2h reminders (`scheduled_for <= now()`), avoiding long-lived in-memory timers and reducing duplicate-send risk through persistent notification state and deduplication. |

---

## 4. Booking, Cancellation & Notification Orchestration

Every appointment mutation follows one deterministic flow: **intake & validation → availability & policy check → locked atomic PostgreSQL commit → post-commit notification & reminder dispatch**.

```mermaid
flowchart TB
    S1["01 INTAKE<br/>Patient picks visit & time<br/>(Web, WhatsApp, or Desk)"]
    S2["02 VALIDATE<br/>Slot open? Type active?<br/>Limits & phone valid?"]
    S3["03 ATOMIC COMMIT<br/>Lock doctor, reserve slot,<br/>save visit & queue notices"]
    S4["04 DISPATCH<br/>Send confirmation now;<br/>schedule 24h & 2h reminders"]
    S5["05 OBSERVE<br/>Audit log, 24h receipt,<br/>staff delivery retry view"]

    S1 --> S2 --> S3 --> S4 --> S5

    S3 --> OA["A. Booking Successful<br/>Appointment saved and time slot reserved.<br/>Confirmation and manage link sent to patient.<br/>24-hour and 2-hour reminders scheduled."]
    S2 -. "Conflict / rule hit" .-> OB["B. Booking Rejected<br/>Slot unavailable, visit type inactive, or booking rule violated (e.g., daily limit or cooldown).<br/>No appointment created.<br/>Patient shown available slots or clinic reception number."]
    S4 -. "Provider failure / timeout" .-> OC["C. Notification Problem<br/>Appointment remains confirmed.<br/>HTTP 429: retry up to three attempts.<br/>Uncertain delivery: no automatic resend; staff review required."]
```

### Core Orchestrated Workflows (5 Simple Rules to Recall)

| Workflow | What happens (in one breath) | Key rule to remember |
| :--- | :--- | :--- |
| **1. Booking** *(Web, WhatsApp, Reception)* | Lock doctor schedule → reserve buffered slot → save encrypted contact, audit, 24h receipt & queue confirmation + 24h/2h reminders atomically. | **Browsing never holds a slot.** Patients get max 1 active visit/day; staff bookings never auto-link patient accounts. |
| **2. Doctor / staff cancel** *(Agenda)* | Mark cancelled with required nonclinical reason → free slot (or block time for doctor) → snapshot live same-day open slots → queue rebooking notice. | **Staff cancel only clinic-created visits;** doctor handles patient visits & time blocks. Suggested slots are never reserved. |
| **3. Patient self-cancel** *(Manage link, Portal, WhatsApp)* | Verify owner & pre-start time → free slot → suppress pending reminders → queue neutral *"Cancelled at your request"* confirmation. | **Under 2h = late** (no fee). **2 cancellations = 3h self-booking cooldown** (reception phone shown). |
| **4. Staff reschedule & status** *(Agenda)* | Move reservation atomically to new buffered slot, replace pending 24h/2h reminders & queue notice; or mark `completed` / `no_show`. | **All-or-nothing reschedule:** if the new slot fails, the original booking stays intact. Patients cancel & rebook instead. |
| **5. Automated reminders & chat** *(Cron + WhatsApp)* | Cron claims due 24h & 2h reminders → re-verifies `confirmed` status & active consent → sends via Meta/Resend; chat handles menu & Confirm/Cancel replies. | **Never send blindly:** cancelled visits or withdrawn consent stop delivery; unrecognized chat always surfaces reception phone. |

> **One-sentence recall rule:** *Every change locks the doctor first, commits booking + occupancy + notice intent together in PostgreSQL, and only calls Meta/Resend after commit.*

### Failure and Safe-Stop Behaviour (6 Predictable Guards)

| What can go wrong | How the system reacts | Safety rule to recall |
| :--- | :--- | :--- |
| **Two people book the same slot** | Row lock (`FOR UPDATE`) queues the second writer; PostgreSQL GiST rejects any overlap (`23P01` → `409`) and shows live alternatives. | **Zero double-bookings**, enforced by the database itself. |
| **Double-click or dropped mobile signal** | 24-hour actor-scoped receipt (`booking_requests`) replays the exact original confirmation without creating a duplicate visit or send. | **Safe retries within 24h;** expired keys are rejected. |
| **Missing consent or bad phone number** | Missing/withdrawn consent suppresses WhatsApp; non-E.164 phones are blocked on `/book` (or marked non-retryable `failed`). | **Never call Meta** without active consent + valid E.164 phone. |
| **Meta or Resend fails / times out** | Booking stays saved. Rate-limit (`429`) retries up to 3 times. Timeouts or `5xx` become **`uncertain`** (never auto-resent). | **Messaging failure never undoes a booking;** never blind-resend `uncertain`. |
| **Server stops right after commit** | Notification row stays `pending` in PostgreSQL; the Cron sweep or staff agenda retry picks it up safely. | **DB row is durable**, even if `after()` stops mid-flight. |
| **Expired token or test flag in prod** | Admin workspace displays a Meta token-expiry warning banner. Test recipient & `0000` test login fail closed in production. | **Fail closed in production** — test shortcuts can never leak live. |

**Notification states at a glance:** `pending` (queued, retryable) · `accepted` (provider accepted API call, not inbox proof) · `failed` (definite error, safe manual retry if retryable) · `uncertain` (unknown outcome, inspect—never auto-resend) · `suppressed` (visit cancelled or consent withdrawn).

---

## 5. Data Model & Domain Governance

PostgreSQL is the authoritative booking store. The schema cleanly separates **operating rules** (`weekly_hours`, `day_overrides`) from **UTC occupancy** (`reservations`) so restoring normal hours never erases appointments or manual doctor breaks.

### Core Entities & Invariants

| Entity / Table Group | Key Information | Relationship / Invariant |
| :--- | :--- | :--- |
| `patient_auth.*`, `staff_auth.*`, `staff_access` | Isolated user/session/OTP tables; `staff_access` role (`admin` \| `staff`), active flag, salted PIN hash, failed count, lock expiry | Separate Better Auth schemas; single admin enforced (`staff_access_pin_owner`); staff cannot hold PINs; deactivation wipes sessions & pending OTPs transactionally. |
| `clinic_settings`, `doctor_profile` | Clinic name, phone, address, IANA timezone; doctor name, default duration, buffer before/after, lead time, horizon | Singleton rows (`id = 1`); `doctor_profile` row serves as the pessimistic lock target (`FOR UPDATE`) for all schedule and booking mutations. |
| `visit_types` | `id`, `name`, `description`, `fee_label` (display-only), `duration_minutes` (5–240), `sort_order`, `is_active`, `is_default` | Partial unique index guarantees at most one default; check constraint requires default to be active; server guarantees >= 1 active visit type. |
| `weekly_hours`, `day_overrides` | Day-of-week opening intervals; clinic-local date override (`closed` holiday or `custom` replacement hours) | `day_overrides` replace weekly hours for one local date only; `assertAppointmentsFit` blocks hour reductions that strand future confirmed appointments (`409`). |
| `reservations` | `kind` (`appointment` \| `block`), UTC `[starts_at, ends_at)` including buffers | Protected by SQL-only GiST exclusion constraint (`reservation_no_overlap` using `tstzrange ... WITH &&`) — physically prevents overlapping bookings and breaks. |
| `appointments` | Explicit `patient_user_id` or staff creator, `visit_type_id`, snapshotted `visit_type_name`/`duration_minutes`/buffers/timezone, `contact_ciphertext`, `status`, cancellation metadata | `status` in `confirmed \| cancelled \| completed \| no_show`. Retains full history and snapshotted visit rules so later settings edits never rewrite past bookings. |
| `booking_audit`, `booking_requests` | Append-only lifecycle events (create, cancel, reschedule, status); 24h actor-scoped idempotency receipts | Audit written inside every mutation transaction; receipts replay exact outcome within 24h and reject expired keys. |
| `notifications`, `whatsapp_consents`, `whatsapp_conversations`, `whatsapp_webhook_messages` | Unified email/WhatsApp jobs (`channel`, `event`, `status`, `scheduled_for`, attempts, safe error, same-day slot snapshot); consent/withdrawal timestamps; encrypted chat state & `wamid` dedupe | Keyed by appointment/event/channel; consent is appointment-specific and withdrawable; WhatsApp sender indexed via keyed hash only; raw payloads and OTPs never persisted. |

### Domain Governance Rules
- **Clinic-local dates vs. UTC occupancy:** Weekly hours, date overrides, daily agendas, and patient limits use the clinic's IANA timezone; all occupancy instants and intervals store UTC (`timestamptz`) with booked timezone/duration/buffer snapshots.
- **Multi-visit-type slot stepping:** With 1 active visit type, slots step by `bufferBefore + duration + bufferAfter`. With multiple active visit types, candidates evaluate on a **15-minute start grid** (or the visit's duration if `< 15m`), checking full `duration + buffers` against hours, breaks, and `reservations` so 45m procedures still pack cleanly beside 15m/30m visits.
- **Cancellation & booking fairness:** Max 1 non-cancelled patient-created visit per clinic-local day (`completed`/`no_show` count; `cancelled` frees the day). Self-cancellation `< 2h` before start is flagged `late` (`= 2h` is on time); 2 patient cancellations trigger a 3-hour self-booking cooldown with reception call fallback.
- **Single-doctor GiST note:** `reservation_no_overlap` relies on singleton `doctor_id = 1` without `btree_gist`. Supporting multiple doctors in V2 requires migrating this constraint to scope per `doctor_id` using `btree_gist`.

---

## 6. Security, PII Protection & Operational Boundaries

| Control | Production Approach |
| :--- | :--- |
| **Identity & session isolation** | Separate Better Auth instances, secrets, cookies, and PostgreSQL schemas for patients vs. clinic staff. `cookieCache: false` enforces live DB checks on every protected request; staff deactivation revokes access immediately. |
| **PII encryption & key separation** | Booking contacts encrypted with AES-256-GCM using dedicated 32-byte `BOOKING_DATA_KEY` + fresh 12-byte IV + `appointment.id` AAD. WhatsApp conversation state encrypted with derived key and keyed sender hash. `BOOKING_DATA_KEY` is isolated from auth secrets and backed up separately. |
| **Admin PIN protection** | Four-digit PINs stored as slow salted hashes bound to server secret (never hardcoded or logged). Persistent serialized DB lockout: 5 failed attempts → 15-minute lock. PIN change requires admin session + current PIN and revokes all admin sessions. |
| **Request & webhook integrity** | Server-side Zod validation at all boundaries; Meta webhook raw-body `X-Hub-Signature-256` HMAC verification; signed scoped manage tokens for guest bookings; private `Cache-Control` headers on authenticated routes; forged-request origin checks. |
| **Ownership & least privilege** | Patients access only explicitly linked appointments or their own signed manage link—never via phone/reference search. Clinic-created visits never auto-link patient accounts. Separate restricted PostgreSQL runtime vs. migration credentials. |
| **Redacted observability** | Tokens, PINs, OTPs, patient contacts, and raw Meta/Resend payloads are never logged. Notification diagnostics record safe error codes and provider message IDs only. |

### Where Automation Acts, Where Clinic Staff Decide

| Boundary Level | Examples | Guardrail |
| :--- | :--- | :--- |
| **Automate within policy** | Slot calculation, conflict checks, booking confirmation, 24h/2h reminders, same-day open-slot snapshots, WhatsApp menu navigation, `late`/cooldown classification. | Deterministic PostgreSQL constraints, active-consent re-checks, E.164 validation, bounded retries (`429` max 3). |
| **Doctor / staff decision required** | Setting clinic hours/overrides/breaks/visit types, cancelling patient-created visits, blocking cancelled time, rescheduling, marking `completed`/`no_show`, investigating `uncertain` sends, handling post-treatment clinical queries. | Authenticated admin/staff session, role-scoped endpoints, required nonclinical reason on cancellations, immutable audit trail. |
| **System must never do** | Provide clinical/medical advice, double-book buffered slots, auto-resend `uncertain` notifications, message unconsented/invalid WhatsApp numbers, auto-link clinic bookings to patient accounts, expose bookings by phone lookup, run migrations at startup, or enable test mode in production. | Database constraints, fail-closed config guards, strict schema/session separation, no clinical records or treatment information stored. |

### Key Architecture Trade-Offs
- **Modular monolith vs. microservices:** One Next.js + Drizzle codebase keeps deployment, typing, and transactional integrity simple for solo clinics while preserving clean domain boundaries (`src/modules/*`).
- **Pessimistic doctor lock + GiST vs. optimistic retries:** Serializing booking writes on the singleton `doctor_profile` row prevents conflicting concurrent scheduling decisions (competing requests wait briefly for the lock), while PostgreSQL's GiST constraint provides an independent engine-level backstop.
- **`after()` + Cron sweep vs. external message broker:** Avoids operating Redis/SQS/separate worker processes in Phase 1 while keeping durable PostgreSQL notification state and safe retry recovery.
- **Application-layer AES-256-GCM vs. DB encryption alone:** Protects patient contact PII even against accidental read-replica dumps or raw table exports, at the operational cost of safeguarding `BOOKING_DATA_KEY`.
- **Single-doctor schema vs. premature multi-tenant SaaS:** Ships faster with simpler queries and stronger constraints; deliberate migrations (including `btree_gist` per-doctor exclusion) will introduce multi-doctor support only when validated.

---

## 7. Engineering, Verification & Operational Readiness

### Engineering Standards
- **Spec-driven incremental delivery:** Every slice defines explicit acceptance criteria in a GitHub issue, ships isolated domain/UI/test changes, and records changed-file purposes and verification evidence in its PR.
- **Strict typing & modular boundaries:** Strict TypeScript, Zod boundary schemas, thin API routes, and isolated domain modules (`identity`, `clinic`, `scheduling`, `booking`, `staff`, `notifications`).
- **Explicit migration discipline:** All schema changes live in ordered, reviewed SQL files (`drizzle/0000`–`0023+`), preserving `0003`'s GiST exclusion constraint. Migrations run explicitly via `pnpm db:migrate` / `pnpm db:migrate:preview`—never on app boot.
- **Three-layer test pyramid (zero live provider sends):**
  - *Unit (`tests/unit/*`, Vitest):* Slot engine, 15-min grid, timezone math, cancellation policies, E.164/env/config guards, email/WhatsApp formatting.
  - *Integration (`tests/integration/*`, Vitest + disposable embedded PostgreSQL 17):* Full migration replay, concurrent double-booking races, idempotency, separate auth schemas, PIN lockout, staff deactivation, notifications, and WhatsApp conversation flows.
  - *End-to-End (`tests/e2e/*`, Playwright Chromium desktop/mobile):* Isolated Next.js + PostgreSQL journeys across auth, clinic setup, availability, calendar, patient/receptionist booking, cancellations, staff management, and notifications.
- **CI quality gates:** GitHub Actions runs lint, typecheck, unit tests, real-PostgreSQL integration tests, Playwright E2E, and production webpack build on pushes and PRs.

### Operational & Product Metrics

| Measure | What It Tracks |
| :--- | :--- |
| **No-show rate** | `no_show / (completed + no_show)` — primary ROI indicator validating 24h/2h reminder impact. *Pilot hypothesis: target 30–60% relative reduction, to be validated against the clinic's baseline.* |
| **After-hours booking share** | Percentage of confirmed bookings created outside clinic opening hours via web `/book` and WhatsApp chat. |
| **Cancellation & backfill recovery** | Doctor/patient cancellations, `late` cancellation ratio, and slots re-booked via same-day backfill links. |
| **Notification delivery health** | Counts by `channel` and `status` (`pending`, `accepted`, `failed`, `uncertain`, `suppressed`), retry rate, and Meta token health. |
| **Integrity & access signals** | `409 SLOT_UNAVAILABLE` collision rate, PIN lockout triggers, webhook signature rejections, and Cron sweep lag. |

---

## 8. Phased Product Roadmap

| Phase | Scope | Exit Evidence |
| :--- | :--- | :--- |
| **Phase 1 — Solo-Clinic Platform (Target Baseline)** | Branded web booking (guest + account), 24/7 WhatsApp booking/cancel, dynamic patient WhatsApp (`#71`), automated 24h/2h reminders (`#82`), multiple visit types (`#83`), frictionless guest booking (`#84`), doctor/staff workspace, agenda/reschedule/backfill, Resend + Meta integration. | **Go-to-Market Gate:** Onboard 2–3 solo specialist clinics for a 60-day pilot; validate live reminder delivery, real before/after no-show drop, and zero double-bookings. |
| **Phase 2 — Doctor Retention** | Auto WhatsApp Google Review request (~2h after `completed`), Patient Directory / quick search with visit history & 1-line visit note, and optional Google Calendar outbound sync (PostgreSQL remains authoritative). | Higher clinic retention, organic clinic Google review growth, and eliminated dual-calendar checking. |
| **Phase 3 — Monetization & Backfill** | Consultation deposits/payments (UPI / Razorpay / Stripe), automated WhatsApp cancellation waitlist backfill (notify 3–5 waitlisted patients on open slot), and Monthly ROI summary card. | Near-zero no-shows on paid deposits, automated slot refill, and clear retention metrics justifying higher pricing tiers. |

---

## 9. System Capability Mapping & Operational Disclosures

| Application Surface | Domain Module(s) | Automated Verification Coverage |
| :--- | :--- | :--- |
| **Patient Web Booking (`/book`)** | `scheduling`, `booking`, `clinic`, `notifications` | `tests/unit/availability.test.ts`, `booking.test.ts`; `tests/integration/booking.test.ts`; `tests/e2e/booking.spec.ts` |
| **Patient Portal & Manage Link (`/login`, `/appointments`)** | `identity`, `booking`, `notifications` | `tests/integration/patient.test.ts`, `cancellation.test.ts`; `tests/e2e/patient.spec.ts`, `cancellation.spec.ts` |
| **WhatsApp Webhook & Reminders (`/api/webhooks/whatsapp`, `/api/cron/*`)** | `notifications`, `scheduling`, `booking` | `tests/unit/whatsapp*.test.ts`; `tests/integration/notifications.test.ts`, `whatsapp-conversation.test.ts`; `tests/e2e/notifications.spec.ts` |
| **Clinic Agenda & Reception Booking (`/admin/appointments`, `/admin/book`)** | `booking`, `notifications`, `identity` | `tests/integration/booking.test.ts`, `cancellation.test.ts`; `tests/e2e/doctor-appointments.spec.ts`, `receptionist-booking.spec.ts` |
| **Clinic Settings, Visit Types, Availability & Calendar (`/admin/settings`, `/availability`, `/calendar`)** | `clinic`, `scheduling` | `tests/unit/clinic-configuration.test.ts`, `calendar-layout.test.ts`; `tests/integration/clinic.test.ts`, `availability.test.ts`; `tests/e2e/clinic.spec.ts`, `availability.spec.ts`, `calendar.spec.ts` |
| **Clinic Auth & Staff Access (`/admin`, `/admin/staff`)** | `identity`, `staff` | `tests/integration/foundation.test.ts`, `staff.test.ts`; `tests/e2e/auth.spec.ts`, `staff.spec.ts` |

### Operational Disclosures & Pre-Launch Gates
- **External clinic provisioning required per deployment:** Live sends require clinic-owned Resend verified domain (`EMAIL_FROM`), Meta WhatsApp Business sender ID, permanent system-user token, and approved Meta utility templates.
- **Pre-launch security hardening (M6 — mandatory launch gate):** Essential auth, validation, encryption, and PIN lockout are built in. Because serverless instances do not share in-memory rate-limit state, do not expose public booking endpoints to broad traffic until distributed rate-limiting and abuse protection are implemented and tested.
- **Backup & key restoration drill (mandatory pre-pilot check):** Verify Neon PostgreSQL point-in-time restore together with `BOOKING_DATA_KEY` recovery before real patients book—restoring the database without the encryption key still leaves patient contact data unrecoverable.
- **Single-doctor architectural constraint:** Revising the `0003` GiST constraint (`btree_gist` per `doctor_id`) and doctor-row locking scope is mandatory before introducing multiple doctors.

---

## 10. Open Decisions, Runbook & Handover Checklist

### Open Decisions Before Live Clinic Pilot
- Confirm production Vercel + Neon hosting region aligned with the clinic's local data-residency requirements.
- Finalize clinic privacy notice, WhatsApp consent wording, and PII archival/deletion retention schedule.
- Confirm Meta utility template exact wording/variables for confirmations, cancellations (with same-day slots), and 24h/2h reminders.
- Confirm PIN-change / forgotten-PIN recovery operational flow (server-side PIN-change service exists; self-service UI/recovery SOP to be finalized before self-managed rollout).
- Agree on support ownership for `uncertain` notification investigations and Meta token rotation alerts.

### Local & Preview Run Guide

| Action | Command |
| :--- | :--- |
| **Install pinned dependencies** | `pnpm install --frozen-lockfile` *(Node 24 LTS / 26, pnpm 12.18.0)* |
| **Start local PostgreSQL 17** | `pnpm db:local` *(127.0.0.1:54329, stored in `.local/postgres`)* |
| **Apply migrations (local / Neon preview)** | `pnpm db:migrate` · `pnpm db:migrate:preview` *(never auto-run at boot)* |
| **Bootstrap initial doctor/admin** | `pnpm db:bootstrap-admin` *(idempotent; requires `BOOTSTRAP_ADMIN_*` env)* |
| **Run application locally** | `pnpm dev` → `http://localhost:3000` |
| **Run full verification suite** | `pnpm check` · `pnpm test:integration` · `pnpm test:e2e` · `pnpm build` |

### Stakeholder Demo Sequence
1. **Clinic setup & visit types (`/admin/settings`, `/admin/availability`, `/admin/calendar`):** Show clinic hours, configured visit types (e.g., 15m/30m/45m + fee labels), a date override, a manual break, and live color-coded Day/Week calendar.
2. **Frictionless web booking (`/book`):** Select a visit type, observe dynamic 15-min slot grid and visibly marked **Unavailable** times, enter details with E.164 WhatsApp consent, confirm, and open the private manage link.
3. **24/7 WhatsApp booking & reminder reply:** Trigger the WhatsApp menu, pick visit type/date/slot, confirm booking, and demonstrate reminder Confirm/Cancel handling.
4. **Doctor cancellation with same-day backfill (`/admin/appointments`):** Cancel a future visit with a short nonclinical reason + optional time block; inspect the generated same-day open slots and date-filtered rebooking link.
5. **Staff boundaries & notification observability (`/admin/staff`, `/admin/appointments`):** Show receptionist booking, role-restricted actions, per-channel notification statuses (`accepted / failed / uncertain`), safe manual retry, and instant session revocation when disabling a staff account.

### Closing Note
Nuvortiq Smart Booking delivers dependable clinic scheduling by pairing **frictionless patient access** (web + WhatsApp + automated reminders + reception escape hatch) with **unconditional engineering discipline** (PostgreSQL GiST non-overlap, strict auth separation, application-layer PII encryption, and safe post-commit messaging).
