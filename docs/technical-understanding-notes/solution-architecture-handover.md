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
> **Document purpose** — Explain the Phase 1 production architecture, scheduling and notification orchestration, data model, security and operational boundaries, engineering verification standards, and phased roadmap for **Nuvortiq Smart Booking**.
>
> **Important boundary** — This document covers the unified **Phase 1 platform** for **one clinic, one branch, and one doctor**, including native web booking, 24/7 WhatsApp conversational booking, clinic/staff agenda management, multiple visit types, and automated 24h/2h reminders. Multi-clinic/multi-doctor SaaS tenancy, clinical records/EHR, online payments/deposits, and Google Calendar sync are explicitly deferred to later phases. Live clinic onboarding still requires clinic-specific domain verification (Resend), Meta WhatsApp Business sender/template approval, and production environment configuration.

---

### Document Build Progress

- [x] **Part 1 — Cover, Executive Summary & Problem Framing** *(Sections 1–2)*
- [ ] **Part 2 — Target Platform Architecture & Core Workflows** *(Sections 3–4)*
- [ ] **Part 3 — Data Model, Domain Rules, Security & Operational Boundaries** *(Sections 5–6)*
- [ ] **Part 4 — Engineering Readiness, Roadmap, Implementation Mapping & Handover** *(Sections 7–10)*

---

## 1. Executive Summary

Independent solo specialist clinics (typically 1 doctor and 1–2 front-desk staff—such as dermatologists, dentists, physiotherapists, and therapists) still manage appointments across disconnected phone calls, manual WhatsApp chats, paper or spreadsheet diaries, or marketplace directories. This fragmentation drives preventable patient no-shows, frequent front-desk interruptions, after-hours booking drop-off, occasional double-bookings, and loss of brand and patient-list ownership.

**Proposed response:** **Nuvortiq Smart Booking**—a native, branded appointment booking platform built around a single transactional PostgreSQL scheduling engine. It brings together frictionless patient web booking, a 24/7 conversational WhatsApp booking assistant, a role-scoped doctor and receptionist workspace, configurable visit types, and automated pre-visit reminders and cancellation backfill—without EHR bloat or competitor ads.

| Capability | Business outcome |
| :--- | :--- |
| **Unified multi-channel booking** | Patients book via a frictionless branded web page or 24/7 WhatsApp chat, while staff book callers and walk-ins on the same engine—capturing after-hours demand with zero double-bookings. |
| **Multiple visit types & dynamic slots** | Supports distinct consultation durations and optional display fee labels (e.g., *New Consultation 30m*, *Follow-up 15m*, *Procedure 45m*) with automatic 15-minute start-grid alignment against clinic hours, overrides, and breaks. |
| **Automated reminders & smart cancellations** | Automated 24-hour and 2-hour WhatsApp and email reminders cut patient no-shows; doctor cancellations release or block time atomically and notify patients with live same-day open slots and a direct rebooking link. |
| **Clinic workspace & strict role boundaries** | Separate patient and clinic authentication (doctor 4-digit PIN, staff email OTP) lets the doctor control hours, breaks, staff access, and policies while keeping receptionists scoped to safe daily operations. |
| **Privacy, reliability & auditability** | Database-enforced overlap prevention, AES-256-GCM encrypted patient contacts, explicit appointment-scoped WhatsApp consent, idempotent booking receipts, and observable post-commit notification states. |

---

## 2. Problem Framing, Scope and Assumptions

The platform is designed to resolve four interconnected operational consequences observed in solo specialist clinics:

1. **Preventable patient no-shows** — Without timely, automated pre-visit reminders on the channels patients actually open (WhatsApp and email), missed visits directly erode high-value specialist chair time.
2. **Fragmented, after-hours booking chaos** — Handling appointments over live phone calls and unguided WhatsApp threads interrupts front-desk staff during clinic hours and loses patients who attempt to book evenings or weekends.
3. **Scheduling conflicts & disruptive cancellations** — Manual calendars break down across mixed visit lengths, appointment buffers, doctor breaks, and last-minute schedule changes—causing double-bookings and manual rebooking phone tag.
4. **Marketplace leakage & EHR bloat** — Third-party healthcare directories promote competing doctors alongside the clinic's listing, while full EHR suites introduce clinical charting, billing, and licensing overhead that solo practices do not want for scheduling.

### Phase 1 Scope Boundary

| In Scope (Phase 1 Platform) | Out of Scope (Deferred to Phase 2 / 3) |
| :--- | :--- |
| Single clinic, single branch, single doctor | Multi-clinic / multi-doctor SaaS tenancy & tenant RLS |
| Frictionless guest & account-linked web booking (`/book`) | Full EHR, clinical charting, prescriptions, or insurance billing |
| 24/7 WhatsApp conversational booking & cancellation | Online consultation payments, deposits, or checkout (Phase 3) |
| Multiple configurable visit types & display fee labels | Google Calendar two-way/outbound sync (Phase 2) |
| Protected doctor & receptionist workspace (`/admin`) | Auto Google Review requests & cancellation waitlist (Phase 2–3) |
| Automated confirmations, cancellation backfill & 24h/2h reminders | Native iOS / Android mobile applications |

### Initial Assumptions to Validate with Each Clinic

> [!NOTE]
> These are clinic onboarding discovery questions to resolve before provisioning a live clinic deployment.

- What are the clinic's exact timezone, weekly opening intervals, standard visit types (names, durations, optional display fee labels), appointment buffers, booking lead time, and booking horizon?
- Does the clinic already own a verified Meta WhatsApp Business Account, dedicated sender phone number, and approved utility templates (confirmations, cancellations, 24h/2h reminders), or will onboarding provision them?
- Which verified clinic domain and sender address (`EMAIL_FROM`) will be used for Resend transactional emails (confirmations, reminders, cancellations, and staff login codes)?
- Do the default patient cancellation rules (2-hour late-cancellation threshold, 3-hour cooldown after two patient cancellations, no online cancellation fees) match the clinic's front-desk policy?
- What local data-privacy notices, patient consent wording, contact retention schedules, and database hosting region apply in the clinic's jurisdiction?
- Who owns operational setup and daily exception handling (the doctor/admin for initial PIN bootstrap and staff access; front-desk staff for reviewing failed or uncertain notification retries)?

---

## Upcoming Sections *(To Be Drafted Next)*

- **3. Target Platform Architecture** *(Part 2)*
- **4. Booking, Cancellation & Notification Orchestration** *(Part 2)*
- **5. Data Model & Domain Governance** *(Part 3)*
- **6. Security, Privacy & Operational Boundaries** *(Part 3)*
- **7. Engineering, Verification & Operational Readiness** *(Part 4)*
- **8. Phased Product Roadmap (Phase 1–3)** *(Part 4)*
- **9. System Capability Mapping & Operational Disclosures** *(Part 4)*
- **10. Open Decisions, Runbook & Handover Checklist** *(Part 4)*
