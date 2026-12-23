# Nuvortiq Smart Booking — Solution Architecture & Technical Handover

> **A simple, WhatsApp-first appointment booking and clinic scheduling platform built for independent specialist clinics.**

| Field | Details |
| :--- | :--- |
| **Document Type** | Solution Architecture & Technical Handover (Phase 1 — Completed & Verified) |
| **Prepared for** | Clinic Stakeholders, Product Owners & Engineering Peers |
| **Prepared by** | Prashant Sahni |
| **Technology Stack** | Next.js (App Router, TypeScript) · Vercel · Neon PostgreSQL (Drizzle ORM) · Better Auth · Meta WhatsApp Cloud API · Resend · GitHub Actions Cron |
| **Updated** | December 2026 (Phase 1 complete on `main`, migrations `0000`–`0025`) |

---

> [!IMPORTANT]
> **What this document covers** — Everything built and verified in **Phase 1** for **one clinic, one branch, and one doctor**: 24/7 phone-first WhatsApp booking & cancellation, instant "Sign in with WhatsApp" on the web, email-based web booking, multiple visit types, automated 24-hour and 2-hour reminders, and a protected doctor/reception workspace.
>
> **What stays outside Phase 1** — Multiple clinics or doctors, medical records / prescriptions (EHR), online payments, and Google Calendar sync belong to Phases 2 and 3. Going live for a real clinic requires that clinic's verified email domain (Resend), Meta WhatsApp Business sender & templates, and production secrets.

---

## 1. Executive Summary — What Problem We Solve

Independent solo specialist clinics (1 doctor + 1–2 front-desk staff) usually juggle phone calls, manual WhatsApp chats, paper diaries, or doctor-listing marketplaces. That leads to missed appointments, long waiting-room delays, interrupted reception staff, lost after-hours bookings, and double-bookings.

### Our 3 Simple Goals
1. **Make booking effortless for patients:** Show real-time open slots on the clinic's website and let patients book directly in WhatsApp in under a minute — **no email code required** for WhatsApp bookings, right-sized visit lengths so waiting time drops, and the clinic's reception phone number always one tap away.
2. **Give the clinic one reliable schedule:** Website bookings, WhatsApp chat bookings, and front-desk reception bookings all write into **one shared PostgreSQL schedule** — making double-bookings impossible — with automatic 24-hour and 2-hour reminders and smart cancellation backfill.
3. **Keep patient data minimal and safe:** Store only basic contact and appointment details — **never medical records, symptoms, or prescriptions**. Lock sensitive contact details with strong encryption, keep patient and staff logins in separate rooms, and hide private details from system logs.

### Phase 1 Capabilities Delivered

| Capability | What it means for the clinic and patients |
| :--- | :--- |
| **Two simple ways to book** | **Book on WhatsApp** (right from the home page, no login wall, no email needed) or **Book on the website** (`/book`) — plus front-desk booking (`/admin/book`). All three share one conflict-proof schedule. |
| **Password-free "Sign in with WhatsApp"** | Patients who booked on WhatsApp can view or cancel their visits on the website without creating a password or typing an email — they tap a button (or scan a QR code), send one pre-filled code in WhatsApp, and the website signs them in automatically. |
| **Multiple visit types & smart slots** | Clinics configure real visit lengths and optional fee labels (*New Consultation 30m*, *Follow-up 15m*, *Procedure 45m*) on a smart 15-minute start grid so appointments fit cleanly without overruns. |
| **Automated 24h & 2h reminders + backfill** | Scheduled WhatsApp and email reminders cut preventable no-shows. If the doctor cancels a visit, patients get the short reason, live same-day open slots, and a direct link to rebook. |
| **Safe doctor & receptionist boundaries** | The doctor signs in with a 4-digit PIN and controls clinic rules; receptionists sign in with email codes and handle daily front-desk bookings without touching doctor policies. |
| **Privacy-first by design** | Zero clinical data stored; encrypted contact records (`AES-256-GCM`), explicit withdrawable WhatsApp consent, duplicate-click protection, and tracked message delivery status. |

---

## 2. How Patients & Clinics Experience Nuvortiq

### Everyday Design Principles (Plain English)
- **Honest live availability:** Patients immediately see clinic hours, holiday or special-hour overrides, and live slot availability. Already-booked times clearly show as **Unavailable** rather than quietly vanishing.
- **Zero login friction for WhatsApp users:** A brand-new patient clicks **Book on WhatsApp** on the home page, sends `"book"`, gives their name once, picks a visit type, date, and time, and is confirmed immediately — **no email address and no email OTP needed**. Returning WhatsApp patients skip even the name step and jump straight to picking a slot.
- **Always a human escape hatch:** Automation never traps a patient. Full dates, late-cancel rules, unrecognized WhatsApp messages, or urgent needs immediately display the clinic's direct reception phone number.
- **Clear non-clinical boundary:** Returning patients can book a configured **Follow-up Visit** (for example, *15 min — Free within 7 days*) or call reception. Nuvortiq never gives medical advice or stores clinical notes; medical questions stay between doctor and patient.

### Privacy & Minimal Data Policy

| Category | Plain-English Rule |
| :--- | :--- |
| **What we store** | Patient name, phone number (for WhatsApp), optional email, visit type, date/time, and consent/audit timestamps. |
| **What we NEVER store** | No symptoms, diagnoses, prescriptions, lab reports, medical history, or payment cards. Cancellation reasons are short non-clinical text only (e.g., *"Doctor unavailable"*). |
| **How it is protected** | Patient contact details (`name`, `email`, `phone`) are locked using strong encryption (`AES-256-GCM`) with a dedicated secret key (`BOOKING_DATA_KEY`) kept separate from login secrets. WhatsApp phone numbers are matched using a secret one-way fingerprint (hash) rather than plain text. Logs automatically hide contacts, codes, and tokens. |

### Phase 1 Scope vs. Later Phases

| Delivered in Phase 1 | Planned for Phase 2 & Phase 3 |
| :--- | :--- |
| One clinic, one branch, one doctor | Multiple clinics or multiple doctors |
| Phone-first 24/7 WhatsApp booking, cancel & reminders | Medical records, prescriptions, or insurance billing (out of scope) |
| Web booking (`/book`), email OTP login & "Sign in with WhatsApp" | Automated Google Review requests & Patient Directory (Phase 2) |
| Multiple visit types with durations & display fee labels | Optional Google Calendar mirror sync (Phase 2) |
| Doctor/staff workspace, daily agenda, reschedule & visit status | Consultation deposits / online payments & waitlist backfill (Phase 3) |

### Checklist Before Onboarding a Live Clinic
- Confirm clinic timezone, weekly hours, visit types (names, durations, fee labels), buffers, lead time, and booking horizon.
- Confirm follow-up policy (dedicated Follow-up visit type vs. reception phone call).
- Set up the clinic's Meta WhatsApp Business sender, public WhatsApp number (`WHATSAPP_PUBLIC_NUMBER`), permanent token, and approved utility message templates.
- Verify the clinic's email domain and sender address (`EMAIL_FROM`) in Resend.
- Confirm cancellation rules (defaults: under 2 hours = late cancel with no fee; 2 cancellations = 3-hour cooldown with reception phone fallback).
- Confirm privacy notice, data retention window, and database hosting region.

---

## 3. System Architecture — How the Pieces Fit Together

Nuvortiq is built as **one clean, well-organized web application** (a modular monolith) running on **Vercel**, backed by **Neon PostgreSQL**, with **Meta WhatsApp Cloud API**, **Resend Email**, and a **GitHub Actions Cron** job handling messaging outside the booking database transaction.

```mermaid
flowchart TB
    subgraph CHANNELS["1. How People Use Nuvortiq"]
        WEB["Patient Website (/, /login, /book, /appointments)<br/>Book on WhatsApp · Sign in with WhatsApp or Email"]
        WA_IN["WhatsApp Chat Assistant<br/>24/7 phone-first booking, cancel, LOGIN code & reminder replies"]
        ADMIN_UI["Clinic Workspace (/admin)<br/>Calendar, hours, visit types, staff & daily agenda"]
        CRON["GitHub Actions Cron (every 10 min)<br/>Triggers due 24h & 2h reminders via CRON_SECRET"]
    end

    subgraph EDGE["2. Front Door & Security Checks (Next.js on Vercel)"]
        AUTH["Separate Login Systems (Better Auth)<br/>Patient: Email OTP + Inbound WhatsApp | Staff: Email OTP | Doctor: 4-Digit PIN"]
        VALID["Input & Signature Guards<br/>Zod schemas, Meta HMAC signature check, origin & cookie checks"]
        ROUTES["Thin API Endpoints (/api/patient, /api/admin, /api/webhooks, /api/cron)"]
    end

    subgraph DOMAIN["3. Core Business Rules (src/modules/)"]
        M_ID["identity & staff<br/>Live DB sessions, PIN lockout, WhatsApp login handshake, instant staff revoke"]
        M_CL["clinic & scheduling<br/>Visit types, 15-min slot grid, holiday overrides, doctor breaks"]
        M_BK["booking (Shared Engine)<br/>Doctor lock, no-overlap rule, duplicate-click shield, reschedule"]
        M_NT["notifications<br/>Consent & phone checks, templates, retry tracking, WhatsApp chat bot"]
    end

    subgraph DATA["4. Single Source of Truth (Neon PostgreSQL + Drizzle)"]
        DB_AUTH["Separate Login Tables<br/>patient_auth.*, patient_whatsapp_identities, whatsapp_login_challenges | staff_auth.*, staff_access"]
        DB_SCHED["Schedule & Busy Time<br/>clinic_settings, visit_types, weekly_hours, day_overrides, reservations (no-overlap)"]
        DB_BOOK["Bookings & History<br/>appointments (encrypted contacts), booking_audit, booking_requests"]
        DB_NOTIF["Messages & Chat Memory<br/>notifications, whatsapp_consents, whatsapp_conversations, webhook dedupe"]
    end

    subgraph EXT["5. External Messaging Services (Called Only After Saving)"]
        META["Meta WhatsApp Cloud API<br/>24/7 chat replies, confirmations, cancellations & reminders"]
        RESEND["Resend Email API<br/>Confirmations, reminders, cancellations, reschedules & login codes"]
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

    M_NT -. "After DB commit (after() & Cron)" .-> META
    M_NT -. "After DB commit (after() & Cron)" .-> RESEND
```

### 5 Plain-English Architecture Rules
1. **One engine for every channel:** Website, WhatsApp, and reception desk all run the exact same booking rules — no mismatched slots or duplicate logic.
2. **PostgreSQL is the boss of the calendar:** Browsing slots never holds a time. When someone confirms, the database locks the doctor's schedule, checks availability, and saves the visit + busy slot + receipt + message job in one atomic step.
3. **Separate doors for patients and clinic staff:** Patient logins (`patient_auth`) and clinic logins (`staff_auth`) live in separate database schemas with different cookies and secrets. Cookie caching is turned off so deactivating a receptionist blocks them on their very next click.
4. **Messages never delay or undo a booking:** Confirmations send right after the database saves (via Next.js `after()`), and 24h/2h reminders sweep every 10 minutes via GitHub Actions Cron. If WhatsApp or email is down, the booking still stays safely saved.
5. **Zero SMS cost for phone sign-in:** Instead of paying for SMS OTPs or paid WhatsApp authentication templates, patients initiate a free WhatsApp message (`LOGIN <CODE>`) inside Meta's free 24-hour customer service window.

### Technology Stack Summary

| Area | Tool Used | Why We Use It (Plain English) |
| :--- | :--- | :--- |
| **Website & APIs** | Vercel (Next.js App Router, TypeScript, Tailwind, shadcn/ui) | Fast global hosting with HTTPS, Preview environments for testing, and post-response `after()` dispatch. |
| **Database** | Neon Serverless PostgreSQL 17 + Drizzle ORM | Reliable cloud PostgreSQL that enforces non-overlapping slots and stores every booking, audit record, and reminder. Explicit reviewed SQL migrations (`drizzle/0000`–`0025`). |
| **Login & Access** | Better Auth + Admin PIN Plugin + Inbound WhatsApp Login Plugin | Live database session checks on every request. Doctor uses 4-digit PIN (5-try lockout); staff use email OTP; patients use email OTP or "Sign in with WhatsApp". |
| **WhatsApp Messaging** | Meta WhatsApp Cloud API + signed webhooks (`uqr` for QR codes) | Handles 24/7 chat booking, dynamic patient confirmations, cancellation backfill, reminders, and `LOGIN <CODE>` sign-in verification. |
| **Email Messaging** | Resend Transactional API | Sends email confirmations, reminders, cancellations, reschedules, and login codes (automatically skipped for phone-only WhatsApp patients who have no email on file). |
| **Reminder Scheduler** | GitHub Actions Cron (`notifications-cron.yml`) + PostgreSQL rows | Runs every 10 minutes, calls the `CRON_SECRET`-protected endpoint, and dispatches due 24h/2h reminders (`scheduled_send_at <= now()`). |

---

## 4. How Phone-First WhatsApp Booking & "Sign in with WhatsApp" Work

One of Phase 1's biggest wins is letting mobile patients book on WhatsApp **with zero email hassle**, and later sign in to the website with one tap — without paying for SMS.

```mermaid
sequenceDiagram
    participant P as Patient (Browser)
    participant S as Nuvortiq Server & DB
    participant W as WhatsApp App + Meta

    Note over P,W: Step A — Start Sign-In on Website (/login)
    P->>S: Clicks "Sign in with WhatsApp"
    S->>S: Creates random 8-char code (e.g. J9B4CS87) + browser secret<br/>Saves hashes in whatsapp_login_challenges (5-min expiry)
    S-->>P: Sets HttpOnly cookie (nuvortiq-wa-login) + shows wa.me button & QR code

    Note over P,W: Step B — Patient Proves Phone Ownership in WhatsApp (Free)
    P->>W: Opens wa.me link or scans QR -> pre-filled "LOGIN J9B4CS87" -> taps Send
    W->>S: Meta sends signed webhook with patient's verified phone + "LOGIN J9B4CS87"
    S->>S: Matches code hash -> finds or creates patient_whatsapp_identities<br/>Marks challenge VERIFIED (linked to patient account)
    S-->>W: Replies in WhatsApp: "You're signed in! Return to your browser."

    Note over P,W: Step C — Browser Automatically Signs In
    P->>S: Browser polls /api/auth/patient/whatsapp/poll every 2s (sends HttpOnly cookie)
    S->>S: Verifies code + same-browser cookie match -> marks CONSUMED<br/>Creates real Better Auth patient session cookie
    S-->>P: Redirects automatically to /appointments (or /book)
```

### First-Time vs. Returning WhatsApp Booking (Plain English)
- **First-time WhatsApp patient:** Clicks **Book on WhatsApp** on the home page → WhatsApp opens with `"book"` ready to send → bot asks for their **Name** (once) → creates their verified phone profile automatically (no email code needed) → guides them through Visit Type, Date, and Time → confirms the visit and sends a direct link to view appointments on the website.
- **Returning WhatsApp patient:** Clicks **Book on WhatsApp** again (same link) or sends `"book"` → the bot already recognizes their verified phone number → **skips asking for their name** and goes straight to picking Visit Type, Date, and Time.
- **Why another person can't hijack the login:** Even if someone guesses or forwards a `LOGIN` code, only the **original browser** holding the hidden `nuvortiq-wa-login` cookie can finish the sign-in. Codes expire in 5 minutes and work only once.

---

## 5. Booking, Cancellation & Notification Flow

Every booking change follows one predictable path: **receive request → check rules & open slots → lock doctor & save everything together → send messages after saving**.

```mermaid
flowchart TB
    S1["1. RECEIVE REQUEST<br/>Patient or staff picks visit & time<br/>(Website, WhatsApp, or Desk)"]
    S2["2. CHECK CLINIC RULES<br/>Is slot open? Visit type active?<br/>Daily limit & phone valid?"]
    S3["3. LOCK & SAVE ONCE<br/>Lock doctor, reserve slot,<br/>save visit & queue notices"]
    S4["4. SEND MESSAGES<br/>Send confirmation now;<br/>schedule 24h & 2h reminders"]
    S5["5. TRACK & RECOVER<br/>Audit log, 24h click shield,<br/>staff retry view"]

    S1 --> S2 --> S3 --> S4 --> S5

    S3 --> OA["Outcome A: Booking Confirmed<br/>Slot is locked and saved.<br/>WhatsApp/email confirmation sent (email skipped if phone-only).<br/>24h and 2h reminders queued."]
    S2 -. "Slot taken or rule hit" .-> OB["Outcome B: Politely Blocked<br/>Slot unavailable, visit inactive, or limit/cooldown reached.<br/>Nothing saved; live open slots or reception phone shown."]
    S4 -. "Provider down / timeout" .-> OC["Outcome C: Message Issue<br/>Booking stays safely confirmed.<br/>Rate limit (429) retries up to 3x.<br/>Uncertain send waits for staff check."]
```

### 5 Core Workflows at a Glance

| Workflow | What happens | Key rule to remember |
| :--- | :--- | :--- |
| **1. Booking** *(Web, WhatsApp, Desk)* | Lock doctor's calendar → reserve buffered slot → save encrypted contact, audit log, 24h click shield, and queue confirmation + 24h/2h reminders together. | **Viewing never holds a slot.** Patients get max 1 active visit/day; front-desk bookings never auto-link to a patient's online account. |
| **2. Doctor / staff cancel** *(Agenda)* | Mark visit cancelled with a short non-clinical reason → free the slot (or block that time if doctor is away) → capture live same-day open slots → send rebooking notice. | **Staff can cancel only desk-created visits;** the doctor handles patient visits and time blocks. Suggested open slots are never reserved. |
| **3. Patient self-cancel** *(Website or WhatsApp)* | Confirm the patient owns the visit and it hasn't started → free the slot → cancel pending reminders → send neutral *"Cancelled at your request"* confirmation. | **Under 2 hours = late** (no fee). **2 cancellations = 3-hour cooldown** before self-booking again (reception phone shown). |
| **4. Staff reschedule & visit status** *(Agenda)* | Move the slot atomically to a new time, replace old 24h/2h reminders, and notify the patient; or mark visit `completed` / `no_show`. | **All-or-nothing move:** if the new slot fails, the original appointment is untouched. Patients cancel and book fresh instead. |
| **5. Automated reminders & chat** *(Cron + WhatsApp)* | Every 10 minutes, Cron picks up due 24h & 2h reminders → double-checks the visit is still confirmed & consent is active → sends via Meta/Resend; chat handles Confirm/Cancel replies. | **Never send blindly:** cancelled visits or withdrawn consent stop reminders automatically; phone-only patients never queue email jobs. |

### 6 Safety Nets When Things Go Wrong

| What could go wrong | How Nuvortiq handles it safely |
| :--- | :--- |
| **Two people book the exact same slot at once** | The doctor's schedule lock lines them up one by one, and PostgreSQL's built-in no-overlap rule (`GiST`) physically blocks any overlap — returning live alternatives to the second person. |
| **Patient double-clicks or loses mobile signal** | A 24-hour duplicate-click shield (`booking_requests`) replays the exact same confirmation without creating a second visit or duplicate message. |
| **Missing WhatsApp consent or invalid phone** | Withdrawn consent skips WhatsApp silently; bad phone numbers are blocked on `/book` (never sent to Meta). |
| **Meta or Resend fails or times out** | The saved booking is **never** rolled back. Temporary rate limits (`429`) retry up to 3 times; timeouts become **`uncertain`** so staff can inspect before deciding whether to resend. |
| **Server restarts right after saving a visit** | Because the message job is already saved in PostgreSQL, the 10-minute Cron sweep or staff retry button delivers it cleanly. |
| **Expired Meta token or test shortcut in prod** | Admin workspace warns when the Meta token is invalid/expired; local test codes (`0000`) fail closed outside localhost development. |

**Message status labels:** `pending` (waiting to send) · `accepted` (provider accepted the request) · `failed` (definite error, safe manual retry if temporary) · `uncertain` (timed out — check first, never auto-resend) · `suppressed` (safely stopped because visit was cancelled or consent withdrawn).

---

## 6. Database Design — Clean & Conflict-Proof

PostgreSQL is the single source of truth (migrations `drizzle/0000` through `0025`). The database separates **clinic opening hours** ("the sign on the front door") from **busy time slots** ("the doctor's appointment notebook") so restoring regular hours never erases booked patients or lunch breaks.

### Main Table Groups

| Table Group | What it stores | Built-in Protection Rule |
| :--- | :--- | :--- |
| `patient_auth.*`, `patient_whatsapp_identities`, `whatsapp_login_challenges` | Patient accounts, live sessions, verified WhatsApp phone links (encrypted phone + keyed hash), and 5-minute single-use `LOGIN` challenges | Completely separate schema from staff; one verified WhatsApp number maps to one patient; placeholder `@whatsapp.local` addresses are blocked from email OTP (`403`). |
| `staff_auth.*`, `staff_access` | Doctor (`admin`) and receptionist (`staff`) logins, active flag, salted PIN hash, and lockout counters | Only one admin can hold a PIN (`staff_access_pin_owner`); disabling a receptionist wipes their active sessions and pending codes immediately. |
| `clinic_settings`, `doctor_profile`, `visit_types` | Clinic name, phone, timezone; doctor defaults & buffers; visit types (`name`, `duration_minutes`, optional `fee_label`, active/default flags) | `doctor_profile` is locked (`FOR UPDATE`) during every booking change. At least one active default visit type is always enforced (`0024`). |
| `weekly_hours`, `day_overrides` | Regular weekly opening times; one-date holiday (`closed`) or special-hours (`custom`) overrides | Shrinking hours is automatically blocked (`409`) if any future confirmed patient would fall outside the new hours. |
| `reservations` | Every busy UTC time block (`appointment` or doctor `block`), including buffers | Database-level no-overlap rule (`reservation_no_overlap` GiST constraint from `0003`) makes overlapping slots physically impossible. |
| `appointments`, `booking_audit`, `booking_requests` | Confirmed/cancelled/completed visits with snapshotted visit rules and encrypted contacts; append-only history log; 24h duplicate-click receipts | Snapshotting duration, name, and buffers means future clinic edits never rewrite historical appointments. |
| `notifications`, `whatsapp_consents`, `whatsapp_conversations`, `whatsapp_webhook_messages` | Queued email/WhatsApp jobs (`scheduled_send_at`, status, attempts, safe error, same-day open slots), appointment consent, encrypted chat state, and webhook dedupe | Re-checks consent before sending; ignores duplicate Meta webhooks (`wamid`); never stores raw chat payloads or OTPs. |

### Key Scheduling Rules
- **Local clinic days vs. exact UTC times:** Daily limits, holidays, and agendas follow the clinic's local timezone; all actual slot start/end times are saved in UTC so daylight-saving changes never cause confusion.
- **Smart 15-minute slot grid:** When a clinic has one visit type, slots step by that visit's full length + buffers. When a clinic has multiple visit types (e.g., 15m, 30m, 45m), open times align on a **15-minute grid** checking the full duration + buffers so different visit lengths pack cleanly side by side.
- **Note for future multi-doctor growth:** Today's database no-overlap constraint assumes `doctor_id = 1`. Adding multiple doctors later will upgrade that constraint to check overlaps per `doctor_id` (using `btree_gist`).

---

## 7. Security, Privacy & Human Boundaries

| Protection Area | How Nuvortiq Keeps It Safe |
| :--- | :--- |
| **Separate logins & instant logout** | Patient and staff auth live in separate schemas with different cookies and secrets. Because cookie caching is disabled, every protected page checks PostgreSQL live. |
| **Encrypted patient contacts** | Contact fields (`name`, `email`, `phone`) use `AES-256-GCM` encryption with a dedicated 32-byte `BOOKING_DATA_KEY` backed up separately from login keys. |
| **Doctor PIN safety** | 4-digit PINs are stored as slow salted hashes. Five wrong tries trigger a persistent 15-minute lockout across servers. Changing a PIN logs out all admin sessions. |
| **Signed webhooks & safe cookies** | Every Meta webhook is verified with its cryptographic signature (`X-Hub-Signature-256`); "Sign in with WhatsApp" binds each login code to an `HttpOnly` browser cookie (`nuvortiq-wa-login`). |
| **Strict data ownership** | Patients only see visits explicitly linked to their own account — never searchable by phone number or booking reference. Clinic-booked visits never auto-link to a patient login. |
| **Clean, private logs** | Phone numbers, emails, OTPs, PINs, and raw provider responses are redacted from logs; staff see only safe error summaries and message IDs. |

### What Automation Handles vs. What Clinic Staff Decide

| Level | Examples | Built-in Guardrail |
| :--- | :--- | :--- |
| **Automated within clinic rules** | Live slot calculation, conflict prevention, instant confirmations, 24h & 2h reminders, same-day open-slot lists, WhatsApp booking & `LOGIN` verification, late-cancel & cooldown rules. | Database constraints, active-consent checks, E.164 phone checks, and bounded retries (`429` max 3). |
| **Doctor / receptionist decides** | Clinic hours, holidays, breaks, visit types, cancelling patient visits, blocking cancelled time, rescheduling, marking `completed`/`no_show`, investigating `uncertain` messages, medical follow-ups. | Authenticated doctor/staff session, role-checked actions, required non-clinical cancellation reason, and audit history. |
| **System will NEVER do** | Give medical advice, double-book a slot, auto-resend an `uncertain` message, message an unconsented number, auto-link front-desk bookings to patient accounts, run migrations automatically on startup, or allow test logins in production. | Hard database rules, fail-closed production guards, isolated auth schemas, and zero clinical data storage. |

---

## 8. Quality, Testing & Verification Coverage

Phase 1 has been verified end-to-end across **three automated test layers** plus an **ordered QA scenario runbook** (zero live sends during automated tests):

- **Unit tests (`tests/unit/`, 14 files — 171 tests):** Slot math, 15-min grid, timezone handling, reminders, visit types, WhatsApp formatting, `LOGIN` code helpers, and security/env guards.
- **Real PostgreSQL integration tests (`tests/integration/`, 12 files — 379 tests):** Full `0000`–`0025` migration replay, concurrent double-booking races, 24h receipts, separate auth schemas, PIN lockouts, staff revocation, reminders, visit types, and phone-first WhatsApp auth/booking.
- **Browser End-to-End tests (`tests/e2e/`, 13 specs — 89 tests):** Full Playwright Chromium desktop & mobile flows covering login, clinic setup, calendar, visit types, web booking, WhatsApp phone auth, cancellations, staff roles, and notifications.
- **Ordered QA Scenario Runbook (`tests/scenarios/`):** Organized cleanly by stage and role (`1-local/` → `2-preview/` → `3-diagnostics/`) so any tester can verify local and live Vercel Preview environments step by step.

### Capability-to-Test Map

| Feature Area | Domain Modules | Verification Coverage |
| :--- | :--- | :--- |
| **Web Booking & Visit Types (`/book`)** | `scheduling`, `booking`, `clinic`, `notifications` | `unit/availability`, `booking`, `visit-types`; `integration/booking`, `visit-types`; `e2e/booking`, `visit-types` |
| **Patient Login, WhatsApp Sign-In & Portal (`/login`, `/appointments`)** | `identity`, `booking`, `notifications` | `unit/whatsapp-login`; `integration/patient`, `cancellation`, `whatsapp-phone-auth`; `e2e/patient`, `cancellation`, `whatsapp-phone-auth` |
| **WhatsApp Bot, Dynamic Sends & Reminders (`/api/webhooks/whatsapp`, `/api/cron/*`)** | `notifications`, `scheduling`, `booking` | `unit/whatsapp*`, `reminders`; `integration/notifications`, `whatsapp-conversation`; `e2e/notifications`; `scenarios/1-local` & `2-preview` |
| **Daily Agenda & Reception Booking (`/admin/appointments`, `/admin/book`)** | `booking`, `notifications`, `identity` | `integration/booking`, `cancellation`; `e2e/doctor-appointments`, `receptionist-booking` |
| **Clinic Setup, Hours & Calendar (`/admin/settings`, `/availability`, `/calendar`)** | `clinic`, `scheduling` | `unit/clinic-configuration`, `calendar-layout`; `integration/clinic`, `availability`; `e2e/clinic`, `availability`, `calendar` |
| **Doctor PIN & Staff Management (`/admin`, `/admin/staff`)** | `identity`, `staff` | `integration/foundation`, `staff`; `e2e/auth`, `staff` |

### Metrics to Watch During Clinic Pilots
- **No-show rate:** `no_show / (completed + no_show)` — tracks the real impact of 24h & 2h reminders (pilot hypothesis: 30–60% relative drop vs. clinic baseline).
- **After-hours booking share:** Share of bookings confirmed outside opening hours via WhatsApp and `/book`.
- **Backfill recovery:** Cancelled visits quickly refilled via same-day open-slot links.
- **Delivery health:** Counts by status (`pending`, `accepted`, `failed`, `uncertain`, `suppressed`) and Meta token health.

---

## 9. Product Roadmap & Pre-Launch Gates

| Phase | Status & Scope | Milestone Goal |
| :--- | :--- | :--- |
| **Phase 1 — Solo-Clinic Platform** | **Completed & verified on `main`.** Phone-first WhatsApp booking + "Sign in with WhatsApp" (`#84`), dynamic patient WhatsApp (`#71`), automated 24h/2h reminders (`#82`), multiple visit types (`#83`), web booking, doctor/staff workspace, agenda/reschedule/backfill, Resend + Meta Cloud API. | **Pilot Gate:** Onboard 2–3 solo specialist clinics for a 60-day pilot to measure real no-show drop and after-hours bookings. |
| **Phase 2 — Doctor Retention** | Auto WhatsApp Google Review link (~2h after `completed`), receptionist Patient Directory & quick search with 1-line visit note, optional outbound Google Calendar sync. | Grow clinic Google reviews organically and eliminate double-checking two calendars. |
| **Phase 3 — Revenue & Backfill** | Consultation deposits / online payments (UPI / Razorpay / Stripe), automated WhatsApp cancellation waitlist backfill, and Monthly ROI summary card. | Near-zero no-shows on paid slots and clear monthly proof of ROI. |

### Mandatory Checks Before Serving Real Patients
1. **Clinic provider setup:** Configure the clinic's own verified Resend sender (`EMAIL_FROM`), Meta WhatsApp Business sender & `WHATSAPP_PUBLIC_NUMBER`, permanent system-user token, approved templates, and `NOTIFICATIONS_CRON_URL` / `NOTIFICATIONS_CRON_SECRET`.
2. **Shared abuse / rate-limit hardening (M6 gate):** Essential auth, encryption, and PIN lockouts are live today. Before opening public traffic broadly, add distributed rate-limiting across serverless instances.
3. **Database + encryption key restore drill:** Practice restoring a Neon PostgreSQL backup together with `BOOKING_DATA_KEY` — a database backup without the encryption key cannot unlock patient contacts.
4. **Multi-doctor schema upgrade (future only):** Upgrade the `0003` GiST constraint to scope per `doctor_id` (`btree_gist`) before adding a second doctor.

---

## 10. Quick Runbook & Live Demo Walkthrough

### Developer Commands

| Task | Command |
| :--- | :--- |
| **Install dependencies** | `pnpm install --frozen-lockfile` *(Node 24 LTS / 26, pnpm 12.18.0)* |
| **Start local PostgreSQL 17** | `pnpm db:local` *(runs on `127.0.0.1:54329`)* |
| **Run database migrations** | `pnpm db:migrate` *(local)* · `pnpm db:migrate:preview` *(Neon Preview)* |
| **Create initial doctor account** | `pnpm db:bootstrap-admin` *(safe to re-run; never overwrites an existing PIN)* |
| **Start local app** | `pnpm dev` → `http://localhost:3000` |
| **Run full test suite** | `pnpm check` · `pnpm test:integration` · `pnpm test:e2e` · `pnpm build` |
| **Run QA scenarios** | Follow [`tests/scenarios/README.md`](../../tests/scenarios/README.md) (`1-local/` → `2-preview/`) |

### 5-Step Stakeholder Demo Flow
1. **Clinic setup & calendar (`/admin/settings`, `/admin/availability`, `/admin/calendar`):** Show visit types (15m/30m/45m + fee labels), a holiday override, a doctor break, and the color-coded Day/Week calendar.
2. **Phone-first WhatsApp booking (Home page → WhatsApp):** Click **Book on WhatsApp** while logged out, book in chat without any email code, and show the instant confirmation with its `/appointments` link (then show how a returning user skips the Name step).
3. **Password-free "Sign in with WhatsApp" (`/login` → `/appointments`):** Click **Sign in with WhatsApp**, send the pre-filled `LOGIN <CODE>` message in WhatsApp, and watch the browser sign in automatically to show the booked visit.
4. **Web booking & doctor cancellation backfill (`/book`, `/admin/appointments`):** Book on `/book` with the 15-min slot grid, then cancel as doctor with a short non-clinical reason + optional time block to show live same-day open slots and the rebooking link.
5. **Staff limits & delivery tracking (`/admin/staff`, `/admin/appointments`):** Show receptionist booking, per-channel delivery badges (`accepted / failed / uncertain`), safe retry, and instant access revocation when disabling a staff account.

### Open Decisions Before First Pilot Clinic
- Hosting region for Vercel & Neon matching local data-residency expectations.
- Final privacy notice wording, WhatsApp consent text, and data retention schedule.
- Final approved Meta utility template wording for confirmations, cancellations, and 24h/2h reminders.
- Operational SOP for forgotten-PIN recovery and support ownership for `uncertain` delivery checks / Meta token rotation.

> **Closing summary:** Nuvortiq Smart Booking pairs **effortless patient booking** (24/7 phone-first WhatsApp chat, one-tap WhatsApp sign-in, smart reminders, and a reception escape hatch) with **rock-solid engineering** (conflict-proof PostgreSQL scheduling, strict login isolation, encrypted contacts, and safe post-commit messaging).
