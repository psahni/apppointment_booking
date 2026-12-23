---
name: run-scenario
description: Executes a documented test scenario from tests/scenarios/ by name (e.g. "run-scenario preview-web-booking-whatsapp-notice" or "run-scenario list") and reports a concise PASS/FAIL verification summary.
---

# Run Scenario Skill

Use this skill whenever the user invokes `/run-scenario <name>`, `run-scenario <name>`, or asks to run or list test scenarios in `tests/scenarios/`.

## Procedure

1. **Resolve the scenario:**
   - If the user passed `list` or no scenario name, read `tests/scenarios/README.md` (and check for any unlisted `*.md` scenario files in `tests/scenarios/`, excluding `README.md`) and present the scenarios grouped by environment (Local, Vercel Preview, Manual Diagnostics) in recommended execution order, then stop.
   - Otherwise, match `<name>` against `tests/scenarios/<name>.md` (case-insensitive, allowing `-` or `_`, excluding `README.md`). If no match is found, list the grouped scenarios and ask which one to run.

2. **Read the scenario doc:**
   - Read `tests/scenarios/<name>.md` to confirm target environment, preconditions, command(s), and pass criteria.

3. **Execute safely:**
   - Run the scenario's documented command/script from the repository root.
   - Never print secrets, access tokens, or database connection strings in logs or replies.
   - For preview/remote scenarios, only use synthetic patient details and pre-authorized demo/test accounts.

4. **Report result concisely:**
   - State **PASS** or **FAIL**.
   - Show only key evidence (e.g., booked slot, notification channel statuses, error codes if any) and next action if failed.
