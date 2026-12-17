# Product Research & Commercial Viability Report: Nuvortiq Smart Booking

_Generated: 2026-12-15 20:32 IST (+05:30) | Branch: main (1b96ec2)_

> [!IMPORTANT]
> **Executive Verdict — Conditional / Pilot-Ready, Not Yet Cold-Sellable**
> - **Sellability Score:** **61 / 100**
> - **Current Commercial Stage:** **Design-Partner / Free Pilot → Managed Setup (after P0 fixes)**
> - **Bottom Line:** Nuvortiq Smart Booking has an unusually strong technical foundation (zero-double-booking PostgreSQL exclusion constraints, encrypted patient contacts, polished UI, atomic doctor rescheduling, and **native WhatsApp conversational booking/cancellation**). However, it is currently missing three commercial table-stakes items that paying clinics expect on day one: **(1) automated pre-visit reminders (24h/2h)**, **(2) frictionless guest/WhatsApp-first web booking without mandatory email OTP**, and **(3) multiple appointment types/durations**. Because the architecture is intentionally single-clinic/single-doctor, **do not try to sell this as self-serve multi-tenant SaaS right now**—position and sell it as a **Done-For-You Branded Clinic + WhatsApp Booking Assistant** (one-time setup fee + monthly retainer) targeting high-fee solo specialists.

---

## 1. Where Our Product Stands (Codebase Ground-Truth Audit)

Verified directly against `src/app/`, `src/modules/`, `src/db/schema/`, and `drizzle/` migrations (`0000`–`0022`).

### Capability Inventory

| Status | Verified Capabilities |
| :--- | :--- |
| **Shipped & Usable Today** | • **Conflict-proof booking engine:** PostgreSQL GiST exclusion constraint (`reservation_no_overlap`) prevents double-bookings under concurrency.<br>• **Patient web journey (`/book`, `/login`, `/appointments`):** Slot grid with unavailable/buffer transparency, passwordless email-OTP login, self-cancellation with 2-hour late-notice policy, 3-hour cooldown after 2 cancellations, 1-booking/day limit.<br>• **WhatsApp Conversational Booking & Cancellation:** Meta Cloud API webhook lets patients message `"Hi"`, verify email once (linking their WhatsApp number), pick date/time, book, and cancel inside WhatsApp.<br>• **Clinic Admin & Staff Workspace (`/admin/*`):** Separate Admin PIN & Staff Email-OTP auth, clinic/doctor settings, weekly hours, holidays/special hours/personal breaks, Day/Week Doctor Calendar, Daily Agenda (Confirmed/Cancelled/Other tabs), Receptionist Booking (`/admin/book`), Staff Management (`/admin/staff`).<br>• **Full Appointment Lifecycle:** Doctor/staff cancellation with reason + optional slot block + same-day available slot suggestions; **atomic doctor rescheduling** with automatic email notice; **Completed / No-Show** status tracking; per-channel notification status with safe retry; WhatsApp token expiration warning banner.<br>• **Security & Demo Polish:** AES-GCM encrypted patient contacts (`BOOKING_DATA_KEY`), multi-theme clinic landing pages (`PlayfulCareHome`, `HoneyCocoaHome`), website embed button, and Maple Clinic interactive demo mode. |
| **Partial / Pre-Production** | • **Outbound Web-Booking WhatsApp (Phase 1):** Still routes to a fixed test recipient; dynamic patient recipients and live Meta WABA template provisioning are not yet enabled for production.<br>• **Resend Email Delivery:** Code is wired and defaults on when configured, but no live verified sender domain is provisioned in production.<br>• **Post-Response Dispatch (`after()`):** No durable background queue/cron worker—an abrupt serverless shutdown can leave notifications pending for manual staff retry.<br>• **Admin Auth UX:** Server-side PIN change exists, but Admin PIN-change screen and Forgotten-PIN recovery UI are not built.<br>• **Launch Hardening (M6):** Shared rate-limiting/abuse protection, privacy/retention policy pages, and backup/restore runbooks remain deferred. |
| **Missing (Commercially High-Impact)** | • **Automated Appointment Reminders (24h / 2h before visit)** — *the #1 ROI driver for clinics*.<br>• **Multiple Appointment Types / Durations** (currently a single `durationMinutes` on `doctorProfile`).<br>• **Guest / Phone-First Web Booking** (currently forces email OTP login before confirming).<br>• **Google Calendar Sync** (planned in docs, not yet implemented).<br>• **Patient Directory / Search** (look up a patient's past visits/no-show count by name or phone).<br>• **Online Payments / Booking Deposits** (Stripe / Razorpay / UPI).<br>• **Basic Analytics Dashboard** (weekly bookings, no-show rate, cancellation trends).<br>• **Multi-Doctor / Multi-Tenant Onboarding** (hardcoded singleton `id = 1`). |

### The Good vs. The Bad

**The Good (Genuine Unfair Advantages)**
1. **Native Two-Way WhatsApp Booking & Cancellation:** Most Western clinic tools (Cliniko, Jane App, SimplePractice) and horizontal schedulers (Calendly, Cal.com, Acuity) do **not** offer native conversational WhatsApp booking out of the box. In WhatsApp-dominant markets (India, UAE, UK private clinics, LatAm, Southeast Asia), this is a massive wedge.
2. **Zero Marketplace Parasitism:** Unlike Practo Ray or Zocdoc, Nuvortiq gives the clinic its own branded booking presence with **zero competitor ads** and **100% isolated, encrypted patient data**.
3. **Thoughtful Clinic-Specific Mechanics:** Doctor-initiated cancellation that automatically sends **same-day open slots + a date-filtered rebooking link** (without locking slots) solves a real daily clinic headache.
4. **Zero-Bloat UX:** Solo doctors who already keep notes on paper or in a separate tool hate paying for bloated EHR suites. Nuvortiq is fast, clean, and modern.

**The Bad (Demo Killers & Adoption Friction)**
1. **No Automated Pre-Visit Reminders:** If a clinic buys scheduling software and still has to manually message/call patients the day before so they don't forget, the product fails its #1 job.
2. **Mandatory Email OTP on `/book`:** Asking a sick or busy patient on mobile to enter an email, switch apps to find a 6-digit code, and come back just to book a doctor's visit causes severe funnel drop-off—especially among older patients or phone-first demographics.
3. **One-Size-Fits-All Slot Duration:** Almost no real specialist clinic has only one appointment length (e.g., *First Consultation 30m* vs. *Follow-Up 15m* vs. *Procedure 45m*).
4. **Developer-Only Onboarding:** Deploying a new clinic currently requires manual `.env` secrets, database migrations, CLI admin bootstrap, and Meta Developer Console webhook/template setup.

### Sellability Scorecard (0–100)

| Dimension | Score | Max | Honest Assessment |
| :--- | :---: | :---: | :--- |
| **1. Core Problem-Solution Fit** | **14** | 20 | Strong end-to-end booking, agenda, reschedule, cancel, and WhatsApp chat; penalized for missing reminders and single visit duration. |
| **2. Table-Stakes Completeness** | **11** | 20 | Missing automated reminders, dynamic production WhatsApp for web bookings, guest web checkout, patient search, and PIN-change UI. |
| **3. Differentiation & Edge** | **11** | 15 | Native WhatsApp conversational booking + same-day cancellation backfill + zero-marketplace-ads branding is genuinely differentiated. |
| **4. UX & Onboarding Friction** | **10** | 15 | Clean, modern UI with themes and loading states, but mandatory web email-OTP adds patient friction and clinic setup is technical. |
| **5. Production & Trust Readiness** | **8** | 15 | Strong DB integrity & contact encryption, but lacks durable reminder/notification worker, live provider provisioning, and M6 abuse limits. |
| **6. Clear ROI & Monetization Hook** | **7** | 15 | Without automated no-show reminders or deposit collection, ROI is mostly "saved receptionist time" rather than provable recovered revenue. |
| **Total** | **61** | **100** | **Pilot-Ready Now → Managed-Setup Sellable after P0 Blockers** |

---

## 2. Market & Competitive Landscape

### Competitive Comparison Matrix (2025–2026 Live Market Data)

| Dimension | **Nuvortiq Smart Booking** | **ConnectAI / MediCure** *(WhatsApp Clinic Tools)* | **Cliniko / Jane App** *(Clinic PMS/EHR)* | **Setmore / Acuity / Calendly** *(Horizontal Schedulers)* | **Manual Status Quo** *(Phone + WhatsApp Chat + Paper)* |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Target Buyer** | Solo doctor + 1–2 staff (1 branch) | Solo & small clinics (1–5 doctors, India/global) | Solo to mid-size allied health & medical clinics | Any solo service business / consultant | Majority of independent solo clinics today |
| **Public Pricing** | *TBD (Rec: \$49–79/mo or ₹1,999–2,999/mo + setup)* | **₹1,280 – ₹1,499/mo** (~$15–$18/mo); ReyanLabs **$79/mo** | Cliniko **~$45/mo** (1 doc); Jane **$59–$99/mo**; SimplePractice **$49–$99/mo** | Setmore **$0–$12/mo**; Calendly **$0–$12/mo**; Acuity **$16–$34/mo**; SimplyBook **$12–$30/mo** | **$0 software** (hidden cost: 1–2 hrs/day staff labor + 15–25% no-shows) |
| **Core Strength** | Branded clinic web + **native WhatsApp booking/cancel** + zero-double-book engine | WhatsApp AI bots, OPD token queues, UPI links, Google review automation | Full clinical notes/EHR, intake forms, billing, HIPAA/GDPR, waitlists | Fast self-serve setup, cheap, Google Calendar 2-way sync, SMS reminders | Zero learning curve; personal human touch |
| **Key Weakness** | No reminders yet, single visit duration, mandatory web email-OTP, 1 doctor | Often clunky UX, variable reliability, Meta per-message markups | Overkill/expensive if you don't need EHR; **no native WhatsApp chat booking** | Not clinic-aware (no doctor cancel-with-slot-backfill, no WhatsApp chat bot) | Missed after-hours bookings, double-bookings, no reminders, receptionist burnout |
| **Switching Cost / Lock-in** | Low (clean clinic-owned data) | Medium | High (clinical notes trapped in EHR) | Low | High inertia ("what we do works fine") |
| **Marketplace / Ads Risk** | **None** (100% clinic-owned) | None (unlike Practo Ray at ₹20k–35k/yr which shows competitor ads) | None | None | None |

> **Key Market Sources:** [Cliniko](https://www.cliniko.com/) (~$45/mo solo, unlimited free admin staff), [Jane App](https://jane.app/) ($59–$99/mo), [SimplePractice](https://www.simplepractice.com/) ($49–$99/mo), [Setmore](https://www.setmore.com/) ($0–$12/mo), [Acuity Scheduling](https://www.acuityscheduling.com/) ($16–$34/mo), [Calendly](https://calendly.com/) ($0–$12/mo), [SimplyBook.me](https://simplybook.me/) ($0–$30/mo), [ConnectAI](https://connectai.care/) (~₹1,499/mo), [MediCure](https://medicure.app/) (~₹1,280/mo), [ReyanLabs](https://reyanlabs.com/) (~$79/mo). Healthcare no-show benchmarks: 5–30% industry no-show rates ($150–$200/missed visit in US/private care), with automated text reminders cutting no-shows by **30–60%** (Cochrane / industry reviews).

### Key Market Insight: Where the White Space Actually Is
- **Competing head-on with Setmore/Calendly at \$10/month is a trap.** They have massive free tiers, instant self-serve onboarding, and 100+ integrations. You cannot win a commodity scheduling race.
- **Competing head-on with Jane App / Cliniko / Eka.care on full EHR is also a trap.** Clinical charting, prescriptions, and insurance claims take years to build and carry heavy regulatory liability.
- **The winning wedge is "WhatsApp-First Clinic Front-Desk Automation without EHR Bloat":** Independent high-fee specialists who *don't* want to migrate their medical notes, *hate* Practo/marketplace commissions, and lose bookings/revenue because patients message on WhatsApp at 10 PM or forget their appointments.

---

## 3. Commercial Viability, Positioning & Pricing ("Will a Client Pay?")

### Direct Verdict: Will a Client Pay Today?
- **Today (as-is): No for cold clients; Yes for 1–3 free/low-cost design partners** *once* Resend + a real WhatsApp Business number are connected.
- **After P0 Fixes (~3–4 weeks of focused work): YES.** With automated 24h/2h WhatsApp & email reminders, frictionless web booking, and multiple visit types, this solves an urgent, measurable revenue leak.

### Beachhead ICP vs. Anti-ICP

- **Ideal Beachhead ICP (Pitch First):**
  - **Independent Solo Specialists** (Dermatologists, Dentists, Physiotherapists, Aesthetic/Skin Clinics, Gynecologists, Pediatricians, Psychologists/Therapists) with **1 doctor + 1–2 front-desk staff**.
  - **High per-visit value:** \$60–\$200/visit (UK/UAE/US/AU private clinics) or ₹800–₹2,500/visit (India Tier-1/Tier-2 specialists).
  - **Pain trigger:** Currently booking via manual WhatsApp/phone, missing evening/weekend inquiries, dealing with 10–20% no-shows, or frustrated with Practo/marketplace fees showing rival doctors.
- **Anti-ICP (Do NOT Pitch Right Now):**
  - Multi-doctor polyclinics or hospitals (singleton architecture blocks them).
  - Insurance-heavy US primary care needing full HIPAA EHR + electronic claims billing.
  - Low-fee general practitioners (₹150–₹300/visit) who won't pay more than ₹500/month.

### Quantified ROI Math (Your Closing Weapon)

| Metric | Private Specialist (UK / UAE / US) | Urban Specialist (India) |
| :--- | :--- | :--- |
| Average Consultation Fee | \$100 | ₹1,500 |
| Appointments / Month (15/day × 22 days) | 330 | 330 |
| Typical No-Show Rate (12%) | ~40 missed visits / mo | ~40 missed visits / mo |
| **Monthly Revenue Lost to No-Shows** | **\$4,000 / mo** | **₹60,000 / mo** |
| Conservative 30% Reduction via Automated Reminders | **12 visits recovered = \$1,200 / mo** | **12 visits recovered = ₹18,000 / mo** |
| Plus 24/7 WhatsApp After-Hours Bookings (+5/mo) | **+\$500 / mo** | **+₹7,500 / mo** |
| **Total Monthly Value Created** | **\$1,700 / mo** | **₹25,500 / mo** |
| **Proposed Nuvortiq Monthly Fee** | **\$69 / mo** *(24x ROI)* | **₹2,499 / mo** *(10x ROI)* |

### Recommended Pricing & Packaging Model

Because each clinic currently requires dedicated provisioning (DB, domain, Resend sender, Meta WABA setup), **turn that constraint into a premium "Done-For-You" advantage**:

1. **Pilot / Design-Partner Offer (First 3 Clinics):**
   - **\$0 setup + free for 60 days** in exchange for weekly feedback, a testimonial/case study, and permission to measure before/after no-show rates. Converts to **50% off for life** (\$35/mo or ₹1,250/mo).
2. **Standard Managed Plan (Clients #4–#20):**
   - **Global / UK / UAE:** **\$299 one-time setup** (custom domain, branded clinic page, WhatsApp Business API + templates, staff training) + **\$69/month** (includes hosting, email, and up to 500 WhatsApp utility conversations/month).
   - **India:** **₹5,999 one-time setup** + **₹2,499/month** (or ₹24,999/year — 2 months free).
3. **Hidden Cost Guardrail:** Explicitly account for **Meta's per-conversation utility template pricing** (reminders and doctor-initiated cancellations occur outside the 24h service window). Include a capped bundle (e.g., 500–1,000 messages/mo) and bill overages transparently so your margins stay >75%.

### Positioning Canvas & 30-Second Client Pitch

- **Competitive Alternatives:** Manual WhatsApp/phone calls, Practo/aggregators, or generic Calendly links.
- **Unique Attributes:** Branded clinic web page + native 24/7 WhatsApp chat booking & cancellation + automatic same-day slot backfill on doctor cancellations + zero competitor ads.
- **Customer Outcome:** Fewer no-shows, zero missed after-hours bookings, and 1–2 hours/day saved for reception—without forcing patients to download an app.
- **Market Category:** **Branded WhatsApp-First Clinic Booking Assistant**.

> **30-Second Pitch:**
> *"For independent specialist clinics losing patients to missed calls and no-shows, Nuvortiq is a branded WhatsApp-first booking assistant that lets patients book, get reminders, and manage visits right inside WhatsApp or on your website in 30 seconds. Unlike Practo or bloated EHR systems, it puts zero competitor ads next to your name, keeps your patient list 100% private, and we set everything up for you in 48 hours."*

### Top 5 Buyer Objections & Honest Answers

| Buyer Objection | Underlying Fear | Honest Response / Proof Point | Product Fix Needed? |
| :--- | :--- | :--- | :--- |
| **"My patients already message us on WhatsApp—why pay for software?"** | Switching effort > gain | *"They keep messaging your exact WhatsApp number—except now they get instant available slots at 11 PM, automatic reminders, and zero double-bookings, while your receptionist stops typing 'is 4 PM okay?' 40 times a day."* | Ensure smooth handoff to human reception when a patient asks a clinical question. |
| **"Why pay \$69/mo when Setmore/Calendly is free?"** | Commoditization | *"Calendly doesn't book patients inside WhatsApp, doesn't send same-day replacement slots when you cancel an afternoon, and doesn't come set up as your branded clinic site."* | Ship P0 reminders + multi-visit types so there's zero parity gap. |
| **"Will older patients struggle with logging in?"** | Patient drop-off | *Today, mandatory email OTP IS a real friction point.* Once fixed: *"Patients just pick a time and enter name + phone—no passwords, no app download."* | **Yes (P0):** Add guest / phone-first web booking. |
| **"What if WhatsApp or email goes down?"** | Operational embarrassment | *"Bookings are saved safely in PostgreSQL first—a message failure never loses an appointment, and your staff agenda flags any failed notice with one-click retry."* | **Yes (P0):** Add durable background retry queue instead of `after()` only. |
| **"What happens to our patient data if we leave?"** | Lock-in & privacy | *"Your patient data is encrypted, never shared with a marketplace, and we export your full CSV anytime you ask."* | **Yes (P1):** Add one-click CSV export in `/admin`. |

---

## 4. High-Leverage Feature Ideas & "Path to Sellable" Roadmap

### P0 — Sellability Blockers (Must Ship Before Charging Cold Clients)

| Feature | Buyer / User Pain Solved | Why It Moves WTP / Adoption | Effort | Competitive Edge |
| :--- | :--- | :--- | :---: | :--- |
| **1. Automated Pre-Visit Reminders (24h & 2h via WhatsApp + Email)** | Patients forget appointments (10–25% no-shows). | **Single biggest ROI driver.** Turns Nuvortiq from "nice booking page" into a measurable revenue-recovery tool. | **M** | One-tap *"Confirm / Cancel"* buttons inside WhatsApp reminder! |
| **2. Production WhatsApp Phase 2 + Durable Notification Queue** | Web-booking WhatsApp still uses fixed test recipient; `after()` isn't durable. | Non-negotiable for live client reliability and scheduled reminders. | **M** | Keeps existing safe-retry & uncertain-send auditability. |
| **3. Frictionless Web Booking (Remove Mandatory Email OTP Gate)** | Patients abandon `/book` when forced to verify email OTP just to book. | Doubles web booking conversion; removes #1 objection about older/busy patients. (Send a magic manage-link in the confirmation instead of gating booking behind login.) | **M** | Matches Setmore/Cliniko speed while keeping `/appointments` secure via signed token or OTP. |
| **4. Multiple Appointment Types / Services** | Clinics have *New Consult (30m)*, *Follow-up (15m)*, *Procedure (45m)*. | Eliminates instant demo disqualification by real specialists. | **M** | Still keeps single-doctor simplicity—just a `services` table with duration & optional fee display. |
| **5. Admin PIN Change & Recovery UI + Basic M6 Rate Limiting** | Doctor locked out or unable to rotate PIN without CLI access. | Production trust & basic operational independence. | **S** | Eliminates founder support tickets. |

### P1 — Adoption & Retention Multipliers (Ship During First 5 Paying Clients)

| Feature | Buyer / User Pain Solved | Why It Moves WTP / Adoption | Effort |
| :--- | :--- | :--- | :---: |
| **6. Google Calendar Two-Way Sync** | Doctor checks personal phone calendar and doesn't want to double-book personal events. | Removes daily friction for the doctor; already planned in docs. | **M** |
| **7. Patient Directory & Quick Search (in `/admin`)** | Receptionist gets a phone call and needs to check a patient's upcoming visit or no-show history. | Makes `/admin` a true daily front-desk hub instead of just a date-by-date list. | **S** |
| **8. Automated Post-Visit Google Review Request (WhatsApp)** | Clinics desperately want more 5-star Google Maps reviews to get new patients. | **Huge perceived value!** When staff marks an appointment `Completed`, send a polite WhatsApp review link 2 hours later. Clinics *love* paying for this (ConnectAI uses it as a headline feature). | **S** |
| **9. One-Click "Waitlist / Backfill" Alert** | When a patient cancels late, the slot goes empty. | Lets clinic notify 3–5 waitlisted patients via WhatsApp when a slot opens—directly recovers lost revenue. | **M** |
| **10. Simple Clinic Insights & CSV Export** | Doctor wants to see monthly bookings, no-show %, and export patient list. | Proves Nuvortiq's ROI every month (prevents churn!). | **S** |

### P2 — Differentiators & Moats (Unlock Higher Pricing Tiers)

| Feature | Why It Wins | Effort |
| :--- | :--- | :---: |
| **11. Consultation Fee / Deposit Collection (Stripe / Razorpay / UPI)** | Collecting even a 20% deposit (or full fee) slashes no-shows to <3%. Justifies a \$99/mo or ₹3,999/mo Pro tier. | **M–L** |
| **12. Optional Patient Intake Note ("Reason for Visit")** | Lets patients share symptoms/visit reason at booking time so the doctor walks in prepared. | **S** |
| **13. AI-Assisted WhatsApp FAQ Handoff** | Answers *"Where is parking?", "What is the consultation fee?", "Do you see kids?"* automatically before launching the structured booking flow. | **M** |
| **14. Multi-Doctor Support (2–5 Doctors per Clinic)** | Unlocks small group practices (2–5x ACV per clinic) once single-doctor PMF is proven. Requires revising the singleton GiST constraint. | **L** |

### Feature Traps to Avoid Right Now
- **Full EHR / Prescriptions / Clinical Charting:** Massive regulatory liability (HIPAA/DPDP medical records) and years of scope. Stay strictly in **patient booking & communication**.
- **Premature Multi-Tenant Self-Serve SaaS Platform:** Don't spend 2 months building Stripe billing portals, subdomain routers, and tenant RLS before 5 real clinics are paying you and using it daily.
- **Native iOS/Android Mobile Apps:** Patients hate downloading a clinic's app just to book once a year. Web + WhatsApp wins on zero friction.

---

## 5. 30 / 60 / 90-Day "Make It Sellable" Action Plan

### Days 1–30: Close the P0 Gap & Land 2–3 Design Partners
- **Product:**
  1. Provision live Resend domain + production WhatsApp Business API sender (Phase 2 dynamic recipients).
  2. Add a lightweight durable cron/queue (e.g., Vercel Cron / pg-boss / scheduled endpoint) to dispatch **24h and 2h reminders** and retry pending notifications.
  3. Ship **Multiple Appointment Types** (2–5 configurable visit durations + optional fee label) and **Guest / Phone-First Web Booking** (no forced email OTP before booking).
- **Demo & Proof:**
  - Record a **90-second Loom video** showing: (a) patient booking via WhatsApp in 20 seconds, (b) automated reminder, (c) doctor cancelling & patient getting same-day open slots automatically.
- **GTM:**
  - Outreach to **20 local solo specialists** (dermatologists, dentists, physios) via WhatsApp/in-person/LinkedIn. Offer a **60-day free pilot** to 2–3 clinics with full white-glove setup.

### Days 31–60: Prove ROI & Convert Pilots to Paid
- **Product:**
  - Ship **Post-Visit Google Review WhatsApp Automation** (triggers on `Completed`) and **Patient Search + Simple No-Show/Booking Stats** in `/admin`.
  - Ship Admin PIN-change/recovery UI and M6 rate-limiting basics.
- **Proof & Retention:**
  - Track hard numbers with pilot clinics: *no-shows before vs. after, after-hours bookings captured, Google reviews gained*.
  - Convert pilot clinics to paid retainers and capture 2 video/written testimonials.

### Days 61–90: Repeatable Sales & Pricing Expansion
- **Product:**
  - Ship **Google Calendar Sync** and **Online Deposit / Fee Collection** (Stripe or Razorpay/UPI depending on target geography).
  - Create a repeatable **48-hour Clinic Onboarding Script** (template repo/deployment checklist so spinning up a new clinic takes <2 hours).
- **GTM:**
  - Launch a dedicated landing page featuring pilot ROI case studies + interactive Maple Clinic demo.
  - Target **10 paying solo clinics** (\$69/mo or ₹2,499/mo + setup fee) before deciding whether to invest in multi-doctor or self-serve multi-tenancy.
