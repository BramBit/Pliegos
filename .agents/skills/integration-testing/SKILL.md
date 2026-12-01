---
name: integration-testing
description: Plan and verify Pliegos PostgreSQL/pgvector, Redis/BullMQ, migration and adapter integration tests with disposable local services. Not for production endpoints, live SECOP or full browser journeys.
---

# Purpose and trigger

Verify persistence, SQL mapping, migrations, queues, jobs and adapter boundaries with real local infrastructure under an approved task.

# Do not use

Not for production database access, destructive tests on shared resources, external API E2E, live SECOP sync, Ollama performance or UI tests. Never assume `DATABASE_URL` points to a disposable database.

# Procedure

1. Identify touched repository, adapter, SQL migration, queue or transaction and inspect corresponding `*.spec.ts` and `src/modules/shared/testing/*`.
2. Enumerate required Postgres/pgvector, Redis, schema and variables; confirm isolated database name, credentials and service ownership. Explicitly approve any DB-mutating command.
3. Define idempotency, rollback, concurrency, lock, retry, not-found and constraint tests. Seed synthetic fixtures only, ensure cleanup and track side effects.
4. Run only approved tests under isolated services. Compare against baseline and capture actual failures, exit status, DB state and logs.
5. Flag schema drift, concurrent-test interference, environment assumptions and changes to public contracts.

# Verified commands and limits

Existing `pnpm db:migrate` **mutates the target database**; `pnpm test` includes integration tests, and `pnpm test:cov` writes coverage. `docker-compose.yml` defines PostgreSQL/pgvector and Redis, but starting services is not part of read-only validation. No dedicated `test:integration` script exists. The existing `src/modules/shared/testing/migrate-test-database.ts` resolves migration paths from compiled location.

# Acceptance and evidence

Report service versions, isolated URLs with credentials redacted, migrations applied in disposable DB, test files, commands/exit status, observed assertions, cleanup result and remaining risks. Do not call a test passed until actually run.

# Security

STOP when DB destination is unclear. Never use `pnpm verify` without separate explicit approval: it drops and recreates `pliegos_verify`.
