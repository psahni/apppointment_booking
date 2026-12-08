---
name: layman-summary
description: >-
  Explains the last implementation in plain, non-technical language (up to 20 lines),
  the way a Product Manager, Engineering Manager, or Lead Engineer updates a client or
  functional stakeholder. Use when the user asks for a layman summary, client-facing
  explanation, stakeholder update, business summary, or non-technical walkthrough of
  the most recent change, commit, PR, or feature.
---

# Layman / Stakeholder Summary

Translate the most recent implementation into a clear, jargon-free explanation (maximum **20 lines**) suitable for a client, clinic owner, or functional stakeholder.

## Step 1: Identify the Last Implementation

Determine what was just built, in priority order (read-only; do not modify files or run tests):

1. **Current conversation:** If a feature, fix, or refactor was just implemented in this chat, use that work as the primary source.
2. **Working tree:** If there are uncommitted changes, inspect `git status -sb` and `git diff`.
3. **Current branch:** If on a feature branch ahead of `main`, inspect `git log --oneline origin/main..HEAD` and `git diff origin/main...HEAD`.
4. **Latest commit:** Otherwise, inspect `git show HEAD`.

Verify actual user-facing behavior from the diff/code so nothing is assumed or overstated.

## Step 2: Translate for a Functional Audience

Write as a PM, EM, or Lead Engineer speaking to a client or operations lead:

- **Zero technical jargon:** Avoid file paths, code identifiers, API routes, database tables, migrations, frameworks, or internal architecture terms.
- **Lead with value and behavior:** Explain what users (e.g., patients, staff, doctor/admin) can now do, what changed in their day-to-day flow, and why it matters.
- **State business rules plainly:** Turn technical safeguards into business outcomes (e.g., "Two people can't accidentally book the same slot" or "If a notification fails, the booking is still safely saved").
- **Set clear expectations:** Briefly mention any intentional boundaries, test-mode behavior, or what comes in the next phase so stakeholders aren't surprised.

## Step 3: Format Within 20 Lines

Keep the entire response to **20 lines or fewer** (including headings and blank lines). Use this compact structure:

- **What's new:** 1–2 lines summarizing the change in everyday language.
- **How it works:** 3–5 short bullets describing the user/team flow and key rules.
- **Safeguards / Good to know:** 1–3 short bullets on reliability, permissions, or limitations.
- **Next / Out of scope (if relevant):** 1–2 lines setting expectations on what comes later.

## Quality Check Before Responding

- Count the lines and confirm the output is **≤ 20 lines total**.
- Re-read as a non-technical client: replace any remaining engineering terms with everyday words.
