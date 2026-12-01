---
name: typescript-type-safety
description: Inspect strict TypeScript contracts, explicit any, unsafe casts, unknown narrowing, nullable data and runtime validation across Pliegos API, ports, jobs and database rows. Not a replacement for tsc or contract tests.
---

# Purpose and trigger

Prevent unsafe assumptions at domain/application/infrastructure boundaries during approved code review or ENG-05 hardening.

# Do not use

Not for arbitrary type rewrites, blanket suppression, `as unknown as` shortcuts, changing public DTOs unnoticed or claiming `strict: true` means the code is type-safe.

# Procedure

1. Read current `tsconfig.json`, `eslint.config.mjs`, affected ports, DTOs, SQL mappings, queue payloads and error handling. Confirm actual TS version and strict flags.
2. Inventory `any`, assertions, missing null checks, unchecked parsed external values and factory parameters; separate test-only convenience types from production risk.
3. Prefer runtime guards/Zod at untrusted boundaries, explicit discriminated results, input DTO/domain separation and precise repository row models. Preserve API and DB shape unless approved.
4. Prioritize high-impact data/auth flows; propose minimal fixes and negative or compile-time tests.
5. Only after approval, run available typecheck and relevant isolated tests; record errors and distinction between type correctness and runtime contract correctness.

# Verified commands and limits

Root `pnpm exec tsc --noEmit` is used by `.github/workflows/ci.yml`; `tsconfig.json` has `strict: true`. Root `pnpm lint` uses ESLint and warns on explicit any. Biome remains future ENG-02 tooling; do not call it now. `pnpm test` requires environment review; no dedicated type-safety script exists.

# Acceptance and evidence

Catalog of typed escape sites with file/symbol, risk, corrected contract, proof of compile/runtime checks, negative test, and any justified unavoidable assertions. Report actual command and exit status; no silent suppressions.

# Security

Treat externally sourced values, authorization claims, tokens and SQL data as untrusted at boundaries; never print secrets in diagnostics.
