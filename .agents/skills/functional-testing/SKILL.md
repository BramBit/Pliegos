---
name: functional-testing
description: Verify Pliegos HTTP API behavior and OpenAPI contracts through functional tests of routes, auth, ownership, input validation, responses and error envelopes. Not for browser UX or external live E2E.
---

# Purpose and trigger

Validate user-visible backend behavior at HTTP boundaries, including role/resource authorization, pagination, error status, data validation and response DTO compatibility.

# Do not use

Not for unit-only logic, frontend browser journeys, live SECOP ingestion or actual external LLM performance; do not redefine API requirements from a generated schema alone.

# Procedure

1. Start from approved use case, controller and `openapi.json`; inspect `src/setup-swagger.ts`, DTOs and `src/test/api-e2e.spec.ts` in current layout.
2. Map endpoint, method, authorization, validated input, success envelope, error envelope, status and request ID behavior to evidence in source and tests.
3. Design positive/negative cases: unauthorized, forbidden owner, invalid DTO, expired auth, missing resource, duplicate action and shape violations.
4. Use synthetic fixtures and an isolated backend/database if execution is authorized. Contract mismatches require a separate approval before changing public DTOs.
5. Capture actual HTTP status/body shape/test outcomes and detect OpenAPI drift.

# Verified commands and limits

`pnpm test` executes Jest `*.spec.ts` under `src`; `src/test/api-e2e.spec.ts` exists. `openapi.json` and `api.http` exist at root. `pnpm verify` checks OpenAPI but also **drops a database** and is forbidden by default. There is no `test:functional` or contract-diff script in the current manifest.

# Acceptance and evidence

Route matrix with method, path, ownership/role, schema version, expected vs observed status/body, negative tests, isolated environment, executed command/exit status, PR/commit and deviations.

# Security

Do not run HTTP tests against production; never expose tokens, emails or personal data in artifacts. Authorization bypass is blocking.
