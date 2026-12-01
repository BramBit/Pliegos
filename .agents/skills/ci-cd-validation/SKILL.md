---
name: ci-cd-validation
description: Review or verify Pliegos GitHub Actions quality gates, pnpm reproducibility, build, TypeScript, lint, architecture, migrations, tests and release separation. Do not modify workflows or deploy without authorization.
---

# Purpose and trigger

Plan and check deterministic CI for the current backend and its future workspace migration; support ENG-06 or a CI-related PR review.

# Do not use

Not for automatically editing workflows, installing dependencies, rerunning paid workflows, changing secrets, using production credentials or deploying on a green lint/build.

# Procedure

1. Identify repository SHA, task and `.github/workflows/ci.yml`; read `package.json`, lockfile, pnpm-workspace, tsconfig, Jest, Docker and dependency-cruiser settings.
2. List gates actually configured and distinguish current from future monorepo/Biome. Verify `pnpm install --frozen-lockfile`, typecheck, style, architecture, build, migrations, test isolation, report artifacts, permissions and external dependencies as source evidence only.
3. Audit failure propagation (`continue-on-error`, ignored baseline, error handling), secret hygiene, least-privilege tokens, cache correctness, action pinning, workflow trigger/paths and release separation.
4. Propose a staged CI design for current paths; preserve existing gates through ENG-01. Distinguish required PR tests from slow/remote integration, nightly or deployment tests.
5. If an authorized workflow change is implemented, use observed CI run/commit logs and deliberate negative cases to prove fail-closed behavior. Never claim a workflow passes merely because YAML parses.

# Verified commands and limits

Actual `.github/workflows/ci.yml` uses pnpm 12.4.2, Node 24, PostgreSQL/pgvector and Redis, then root `pnpm exec tsc --noEmit`, `pnpm format:check`, `pnpm lint`, `pnpm check:arch`, `pnpm db:migrate`, `pnpm test`. Migration and test execution require isolated resources. No Biome script or monorepo build matrix exists. `pnpm verify` is intentionally excluded due to DROP/CREATE DATABASE side effects.

# Acceptance and evidence

Gate matrix (trigger, current command, dependencies, expected blocker status, artifact), SHA-linked workflow logs, pass/fail tests, security assumptions, compatibility and rollbacks. Clearly label proposals not implemented.

# Security

Never inject secrets into example workflows, run deployment or database mutation, or weaken gates via blanket ignores/continue-on-error for convenience.
