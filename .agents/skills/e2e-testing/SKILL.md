---
name: e2e-testing
description: Design and validate approved full Pliegos API/worker or future frontend user journeys, with explicit isolation of DB, queue, SECOP, AI and email dependencies. Do not run live external flows by default.
---

# Purpose and trigger

Verify critical product paths from entry to persisted outcome, including sync, profile setup, explanations, feedback, alerts, and future frontend journeys, when the task has an approved E2E plan.

# Do not use

Not for routine unit tests or automatic smoke execution on a developer machine. Frontend is not implemented. Never claim live SECOP/LLM or deployed system works based on a scripted source file.

# Procedure

1. Identify journey, environment, entry points, state transitions, expected contract, and observable artifacts. Separate backend integration E2E from future browser/UI E2E.
2. Inspect `scripts/run-full-flow-e2e.ts` and `src/test/api-e2e.spec.ts` to determine whether they call external services or write database state.
3. Prepare synthetic fixtures, deterministic SECOP/AI stubs where meaningful, isolated Postgres/Redis/SMTP, and cleanup plan. Identify costs and nondeterministic dependencies explicitly.
4. Request specific authorization for any network call, service startup, migration, or writable database. If not approved, deliver only a non-executed test plan.
5. If authorized and executed, record each journey step, result, state change, timing only if measured, logs and recovery behavior.

# Verified commands and limits

Root script `pnpm e2e` invokes `node dist/scripts/run-full-flow-e2e.js` after build and can access local DB and external SECOP/Ollama-like dependencies; it is **not safe to run as a simple health check**. `pnpm test` includes the Jest API E2E file, but is not equivalent to the full-flow script. No frontend E2E runner exists.

# Acceptance and evidence

A journey is verified only with observed end-to-end outputs under a recorded environment and SHA. Include input fixtures, intermediate state, final assertions, failures, external stubs/live distinction, cleanup, and blocked scenarios.

# Security

No real accounts, secrets, production sync, unapproved usage costs or destructive cleanup of shared resources.
