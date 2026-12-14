---
name: sdd-workflow
description: >-
  Enforces Specification-Driven Development (SDD) mode before implementing any
  feature, fix, or refactor. Always activate before writing code: first present
  the work Title, Description, Scope, and Problem Specifications for approval,
  then present the Technical Design for approval, and only then move to coding
  and verification.
---

# Specification-Driven Development (SDD) Workflow

Never jump straight into implementation. Every feature, bug fix, or refactor follows three strict, gated phases:

## Phase 1 — Scope & Problem Specification (Gate 1)

Before designing or writing any code, present:
1. **Title:** Short, clear name of the work (matching or proposing the GitHub issue title).
2. **Description:** Concise summary of what problem we are solving and why it matters.
3. **Scope:**
   - **In scope:** Exact user-visible outcomes and behaviors.
   - **Out of scope:** Explicit boundaries to prevent scope creep or over-engineering.
4. **Problem Specification & Acceptance Criteria:** Testable, concrete conditions that define "done."
5. **Open Questions / Decisions:** Any product or permission ambiguity that needs the owner's call.

**STOP here.** Do not design implementation details or write code until the owner approves Phase 1 (or explicitly tells you to combine Phase 1 & 2).

## Phase 2 — Technical Design (Gate 2)

After Phase 1 is approved, present a simple, readable, maintainable design:
1. **Architecture & Flow:** How data and requests move through the existing modules (no unnecessary abstractions).
2. **Schema & Migration Impact:** Exact tables/constraints touched (preserving existing invariants like PostgreSQL non-overlap constraints).
3. **API & UI Contract:** Endpoints, payloads, error codes, and user-facing controls.
4. **Files to Create / Modify:** Minimal file list.
5. **Verification Plan:** Exact unit, integration, build, and E2E commands to run.

**STOP here.** Wait for explicit owner approval before editing code, migrations, or tests.

## Phase 3 — Implementation & Verification

Only after Phase 2 is approved:
1. Create/confirm the governing GitHub issue and branch cleanly off `main`.
2. Implement strictly what was approved — keep code simplistic, readable, and maintainable.
3. Run the agreed verification checks and report exact commands, results, changed files, and any limitations.
4. Never claim a check passed unless it was actually executed and succeeded.
