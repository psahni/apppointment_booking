---
name: code-review
description: >-
  Reviews code changes, branches, commits, or pull requests in Nuvortiq Smart Booking
  against the project's domain invariants, auth boundaries, PostgreSQL transaction and
  migration rules, post-response notification design, and MVP scope guardrails. Use when
  the user asks for a code review, PR review, diff audit, or pre-merge check in this repo.
---

# Nuvortiq Smart Booking — Code Review

Perform a thorough, codebase-grounded review tailored to **Nuvortiq Smart Booking** (one clinic, one branch, one doctor; Next.js App Router, strict TypeScript, PostgreSQL, Drizzle ORM/Kit).

## Rules of Engagement

- **Read-only by default:** Do not edit files unless the user explicitly asks to apply fixes.
- **Verify against code, not stale docs:** Active docs (`AGENTS.md`, `docs/*.md`) occasionally lag behind merged code; confirm actual behavior directly in `src/` and `drizzle/`.
- **Do not run tests unprompted:** Follow repository guidance—only run `pnpm check`, integration, or E2E commands when the user asks for verification. Always report clearly which checks were run vs. not run.
- **Never expose secrets:** Never read or echo values from `.env.local`, `.env.preview`, or `.local/*.env`. Inspect `.env.example` and `src/platform/env.ts` instead.

## Step 1: Identify Scope and Target

1. Determine what is being reviewed:
   - Uncommitted changes: `git status -sb` and `git diff` (plus untracked files if relevant).
   - Branch changes: compare against `origin/main` (`git diff origin/main...HEAD`), not just local `main`, in case local `main` is out of sync after squash merges.
   - Commit range or PR: `git show <sha>` or `gh pr view <num>` / `gh pr diff <num>`.
2. Check for the governing GitHub issue (`gh issue view <num>`) if referenced in the branch, commits, or PR. Verify acceptance criteria and scope boundaries.
3. Inspect the changed file list (`--stat`) for:
   - Unrelated edits or reformatted untouched files.
   - Out-of-scope features (multi-clinic/tenancy/RLS, Prisma, payments, clinical records, patient rescheduling, unapproved M6 abuse infrastructure, or live external sends/provisioning).
   - Accidental commits of ignored/local files (`.env*`, `.local/`, `test-results/`, `coverage/`).

## Step 2: Read the Full Diff with Surrounding Context

1. Read the entire diff—never review only file summaries.
2. Open surrounding code in modified modules, schemas, route handlers, and tests to verify callers, DB constraints, and error paths.
3. Verify architectural layering:
   - `src/app/api/**` stays a thin HTTP adapter (wiring services, `after()`, and handlers).
   - Domain rules and persistence live in `src/modules/**` with `import "server-only"` on server modules.
   - UI components in `src/app/**` and `src/components/**` do not embed privileged logic or leak secret/internal state.

## Step 3: Audit Against Project Invariants

Read [references/invariants.md](./references/invariants.md) and check every domain touched by the change:

1. **Auth, Sessions & Role Boundaries** — when touching `src/modules/identity/`, `src/modules/staff/`, `src/app/admin/`, `src/app/login/`, `/api/auth/*`, or session checks.
2. **Scheduling, Transactions & Booking Policies** — when touching `src/modules/scheduling/`, `src/modules/booking/`, `/book`, `/appointments`, `/admin/book`, `/admin/appointments`, `/admin/availability`, or `/admin/calendar`.
3. **Database, Migrations & Data Protection** — when touching `src/db/schema/`, `drizzle/`, `scripts/migrate.ts`, or contact/conversation encryption.
4. **Notifications, Email & WhatsApp** — when touching `src/modules/notifications/`, `src/platform/`, `/api/webhooks/whatsapp`, or `after()` dispatch hooks.
5. **HTTP Safety, UI & PR Hygiene** — for all API routes, forms, env config, and documentation updates.

## Step 4: Evaluate Tests & PR Handoff Readiness

- **Test coverage:** Check whether meaningful behavior tests exist for the changed invariants (unit in `tests/unit/`, real PostgreSQL transactions/migrations/auth in `tests/integration/`, Playwright flows in `tests/e2e/`). Verify tests use synthetic data, isolated disposable databases, and mocked providers (no live external calls).
- **PR readiness (if reviewing a PR):** Confirm the description documents changed-file purposes, non-obvious logic needing review, exact verification evidence, and unresolved limitations.

## Step 5: Deliver the Review Report

Structure the response concisely using this format:

1. **Verdict & Summary:** `Approve`, `Approve with minor notes`, or `Request changes`, followed by a brief summary of what the change does and overall risk.
2. **Findings (highest severity first):**
   - **`Blocker`** — auth/role bypass, double-booking or lost-update race, dropped `reservation_no_overlap` constraint, secret/PII leak, provider call inside DB transaction, broken migration, or core invariant violation.
   - **`Major`** — functional bug, missing Zod/origin/session guard, broken idempotency/retry semantics, policy mismatch (2h/3h cancellation, daily limit, staff permissions), or unmet acceptance criterion.
   - **`Minor`** — clarity/maintainability issue, small UX/accessibility issue, missing focused test, or stale `.env.example`/`README.md` note.
   - For each finding, cite exact `file:line`, explain the concrete failure mode or violated invariant, and suggest a specific fix. If there are no findings, state that explicitly and mention any residual risks or unchecked areas.
3. **Scope & Acceptance Check:** Note any missing criteria or out-of-scope additions.
4. **Verification Status:** State clearly what checks were run (or that no commands were run) and list the focused commands to run if verification is needed (e.g., `pnpm check`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm build`).
