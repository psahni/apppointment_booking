# Product Research Frameworks & Rubrics

Use these structured templates during Steps 3, 4, and 5 of the `product-research` skill to keep analysis rigorous, comparable, and actionable.

---

## 1. Competitive Comparison Matrix

Include direct competitors, horizontal substitutes, and the manual status quo.

| Dimension | Our Product | Direct Comp A | Direct Comp B | Horizontal Substitute | Manual Status Quo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Target Buyer** | | | | | |
| **Pricing (Public)** | | | | | |
| **Core Workflow Strength** | | | | | |
| **Key Missing / Weak Area** | | | | | |
| **Setup & Onboarding Time** | | | | | |
| **Lock-in / Switching Cost** | | | | | |
| **Top User Complaint (Reviews)** | | | | | |

---

## 2. Sellability Scorecard (0–100)

Score each dimension honestly based on **what exists in code today**, not future plans.

| Dimension | Max | Scoring Guide |
| :--- | :---: | :--- |
| **1. Core Problem-Solution Fit** | 20 | Does it solve a painful, frequent, high-priority workflow end-to-end without manual workarounds? |
| **2. Table-Stakes Completeness** | 20 | Are non-negotiable buyer expectations met (real notifications, production auth, core CRUD, reliability)? |
| **3. Differentiation & Edge** | 15 | Is there a clear reason to pick this over free/cheap incumbents or manual WhatsApp/phone? |
| **4. UX & Onboarding Friction** | 15 | Can a non-technical client and their customers use it in minutes without hand-holding? |
| **5. Production & Trust Readiness** | 15 | Hosting, real provider integrations, data privacy/backups, error recovery, and basic security in place? |
| **6. Clear ROI & Monetization Hook** | 15 | Can you prove in 2 minutes that the product pays for itself (time saved or revenue gained)? |
| **Total** | **100** | |

### Commercial Readiness Bands
- **0–39 (`Not Yet Sellable`):** Prototype or internal build. Fix P0 blockers before pitching.
- **40–59 (`Design-Partner / Free Pilot`):** Strong core, but missing production plumbing or key table stakes. Offer free/discounted pilot to 1–3 friendly clients to validate real usage.
- **60–79 (`Sellable as Managed / Custom Setup`):** Ready to charge a setup fee + monthly retainer with white-glove onboarding (founder-led setup).
- **80–100 (`Self-Serve SaaS Ready`):** Repeatable onboarding, production-hardened, clear packaging, ready for scalable acquisition.

---

## 3. Positioning Canvas (April Dunford Adapted)

Fill in all 6 elements before writing the client pitch:

1. **Competitive Alternatives:** What would the buyer do if our product didn't exist? (Usually manual chat/phone + a cheap generic tool.)
2. **Unique Attributes:** What concrete capabilities do we have that alternatives lack or complicate?
3. **Value (Customer Outcomes):** What measurable business benefit do those attributes create?
4. **Target Beachhead Customer (ICP):** Who cares *most* about that value right now? (Be narrow: industry, team size, geography, channel habits.)
5. **Market Category:** What mental box makes our value immediately obvious? (e.g., "WhatsApp-first clinic booking assistant", not "scheduling platform".)
6. **Relevant Trend (Optional):** What market shift makes this urgent *now*?

### 30-Second Client Pitch Formula
> "For **[Beachhead ICP]** who struggle with **[Acute Daily Pain]**, **[Product Name]** is a **[Market Category]** that **[Primary Measurable Outcome]**. Unlike **[Main Alternative / Status Quo]**, it **[Key Differentiator]**—without **[Main Buyer Fear, e.g., complex setup / per-seat bloat / forcing customers to install an app]**."

---

## 4. Objection-Handling Table

Always anticipate the 5 hardest questions a skeptical buyer will ask:

| Likely Buyer Objection | Underlying Fear | Honest Response / Proof Point | Product Fix Needed? |
| :--- | :--- | :--- | :--- |
| "We already manage this on WhatsApp / phone." | Switching effort > perceived gain | | |
| "Why pay when [Free/Cheap Tool] exists?" | Commoditization | | |
| "What if notifications fail or double-bookings happen?" | Operational embarrassment | | |
| "Will my staff / customers actually use it?" | Adoption failure | | |
| "What happens to our data / what if we cancel?" | Trust & lock-in | | |

---

## 5. Feature Prioritization Matrix (WTP & Adoption Lens)

Evaluate every new feature idea through **commercial impact**, not engineering coolness:

- **P0 — Sellability Blocker:** Without this, a paying client cannot go live or will churn within 30 days.
- **P1 — Adoption & Retention Multiplier:** Increases daily usage, reduces staff workload, or visibly drives revenue/bookings.
- **P2 — Differentiator / Moat:** Creates a compelling "wow" in demos or justifies a higher pricing tier.
- **Trap to Avoid:** Sounds impressive in a backlog, takes weeks to build, but zero clients ask for it during sales calls (e.g., premature multi-tenancy, complex analytics dashboards, over-engineered enterprise RBAC before having 10 paying users).
