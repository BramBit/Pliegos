---
name: unit-testing
description: Design or validate isolated unit tests for Pliegos domain entities, value objects, pure services and use cases with mocked ports. Use for narrow deterministic behavior, not database or network integration tests.
---

# Purpose and trigger

Protect pure business rules and branch behavior with small deterministic tests tied to an approved task, especially matching, criteria evaluation, value objects and error semantics.

# Do not use

Not for HTTP contract tests, real PostgreSQL/Redis, SECOP requests, AI calls, migrations or full product journeys. Avoid masking coverage with mocks that bypass the behavior under test.

# Procedure

1. Locate existing `*.spec.ts` near target `src/` files and read contracts and business invariants.
2. Derive table-driven normal, boundary and error cases, focusing on observable outputs and state; use fakes for ports, clock and random IDs.
3. Keep tests deterministic and independent of DB/queue/network; avoid replacing production modules merely to satisfy a test.
4. If implementation is authorized, change only relevant test files; otherwise propose test cases and expected outcomes.
5. Before execution, check test configuration, permissions and environment. Capture actual suite names, passes/failures, exit codes, and any side effects. Explain unexecuted cases.

# Verified commands and limits

Current root `pnpm test` and `pnpm test:cov` exist and select `*.spec.ts` under Jest `rootDir: src`. **The command `pnpm test` runs mixed suites and can reach databases**; do not run until isolation is verified. No `test:unit` script currently exists. `pnpm exec tsc --noEmit` is defined in CI, but typecheck is not proof of unit tests.

# Acceptance and evidence

Every affected invariant has reproducible cases and assertions, including negative/boundary scenarios. Report path, suite, test names, command exactly executed, environment, result, coverage only if measured and residual gaps.

# Security

No fixture with real tokens or personal data. Do not run `pnpm verify` or data-changing scripts to set up unit tests.
