# Nuvortiq Smart Booking — Product Research Brief (Action Version)

_Generated: 2026-12-16 12:54 IST (+05:30) | Mode: Action Brief_

## 1. Verdict
- **Sellability Score:** **61 / 100** — **Pilot-Ready Now**, **Paid-Ready after 3 P0 fixes** (~3–4 weeks).
- **Will a client pay today?** **Conditional / Not yet for cold clients.** Friendly solo doctors will pilot it for free once live email + WhatsApp are connected, but cold buyers will hesitate until automatic pre-visit reminders, easier web booking, and multiple visit lengths exist.

## 2. Where We Stand (Verified in Code)
- **What's strong:**
  - **WhatsApp-native booking & cancellation:** Patients book and cancel right inside WhatsApp—something major tools like Calendly, Setmore, Cliniko, and Jane App don't offer out of the box.
  - **Zero double-bookings + smart doctor cancellations:** Database-enforced slot locks, atomic rescheduling, and automatic same-day open-slot suggestions when a doctor cancels.
  - **Zero competitor ads & clean UX:** Unlike Practo, the clinic owns its branded site and encrypted patient list without paying for bloated EHR features.
- **What's holding it back:**
  - **No automatic 24h / 2h pre-visit reminders** (the #1 reason clinics pay for booking software).
  - **Mandatory email OTP before web booking (`/book`)** causes heavy mobile drop-off for patients.
  - **One fixed visit duration** (no *New Consult 30m* vs. *Follow-up 15m*) and **no production WhatsApp Phase 2 / durable reminder worker** yet.

## 3. Competitors & Market Wedge
- **Cheap generic schedulers** ([Setmore](https://www.setmore.com/) \$0–12/mo, [Calendly](https://calendly.com/) \$0–12/mo, [Acuity](https://www.acuityscheduling.com/) \$16–34/mo): Easy and cheap, but no native WhatsApp chat booking or clinic cancellation backfill. Don't compete on price here.
- **Full clinic EHR suites** ([Cliniko](https://www.cliniko.com/) ~\$45/mo, [Jane App](https://jane.app/) \$59–99/mo, [SimplePractice](https://www.simplepractice.com/) \$49–99/mo): Heavy, expensive, and lack native WhatsApp booking.
- **WhatsApp clinic tools / marketplaces** ([ConnectAI](https://connectai.care/) ~₹1,499/mo, [MediCure](https://medicure.app/) ~₹1,280/mo, [ReyanLabs](https://reyanlabs.com/) ~\$79/mo, Practo Ray ₹20k–35k/yr): Prove strong demand; Practo's biggest complaint is showing rival doctors on your page.
- **Our open wedge:** **Branded, Done-For-You WhatsApp-First Clinic Booking** — no EHR bloat, no marketplace ads, set up for the doctor in 48 hours.

## 4. Who Buys, ROI & Pricing
- **Best first customer:** Independent **solo specialists** (dermatologists, dentists, physios, skin clinics, therapists) with 1 doctor + 1–2 front-desk staff and high visit fees (₹800–₹2,500 or \$60–\$200/visit). Skip multi-doctor hospitals and insurance-heavy EHR practices.
- **Simple ROI:** Automated reminders cut no-shows by 30–60%. Saving just **2–3 missed visits/month** recovers ₹3,000–₹4,500 (or \$200–\$300) — an easy **10x+ ROI**.
- **Recommended pricing:** Free 60-day pilot for the first 2–3 clinics; then **₹5,999 setup + ₹2,499/mo** (India) or **\$299 setup + \$69/mo** (UK/UAE/US), including a capped WhatsApp message bundle.
- **1-sentence pitch:** *"We set up your clinic's own branded website and 24/7 WhatsApp booking assistant in 48 hours—cutting no-shows with automatic reminders and zero competitor ads."*

## 5. Top 5 Next Moves (and Traps to Skip)
1. **Ship automated 24h & 2h reminders (WhatsApp + Email)** on a durable background schedule + live WhatsApp Phase 2.
2. **Add multiple visit types/durations** (e.g., New Consult, Follow-up, Procedure).
3. **Allow guest / phone-first web booking** (remove mandatory email OTP before confirming; send a manage link instead).
4. **Add post-visit Google Review WhatsApp link** (triggers when marked `Completed` — doctors *love* paying for this) + simple patient search.
5. **Offer 2–3 local solo specialists a 60-day free pilot** to collect real before/after no-show proof.
- **Traps to skip right now:** Full EHR/prescriptions, multi-tenant self-serve billing, and native mobile apps.
