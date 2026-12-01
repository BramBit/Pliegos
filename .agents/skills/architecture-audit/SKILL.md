---
name: architecture-audit
description: Audit Pliegos DDD, hexagonal dependency direction, SOLID, module cycles, port/adapter boundaries and known dependency-cruiser violations. Use for review or architecture tasks, not unsolicited refactoring.
---

# Purpose and trigger

Classify actual architecture violations and propose minimal, testable boundary fixes for approved reviews and ENG-04 planning or implementation.

# Do not use

Not for rewriting the monorepo, applying ENG-04 changes before approval, introducing generic abstraction layers or calling all test-only imports production violations. Avoid treating absence of scanner errors as proof of correctness.

# Procedure

1. Record HEAD, inspected paths and task; inspect `.dependency-cruiser.js`, `.dependency-cruiser-known-violations.json`, module imports, ports, use cases, adapters and tests.
2. Separate production dependencies from `*.spec.ts`-only imports. Identify `type-import` cycles vs runtime module/DI cycles. Trace cross-module ownership and `forwardRef` usage.
3. Compare policy with verified code: domain independent of technology; application to ports, not infrastructure; adapters inward; DI/composition on outer boundary. Check SOLID only where evidenced by responsibilities.
4. Classify `Verified`, `Inferred`, `Unverified`, `Proposed`, affected symbols, risk, severity and minimum remedy, and preservation of public contracts.
5. If remediation separately approved, require unit/integration tests and compare full scanner output before/after; remove baseline exceptions only for resolved issues.

# Verified commands and limits

Current root `pnpm check:arch` invokes `depcruise src --config .dependency-cruiser.js --ignore-known` (known violations suppressed). `pnpm check:arch:all` invokes the same with `--no-ignore-known` and is expected to **report existing debt**. `pnpm exec tsc --noEmit` is independent. Current known violations: 10 dependency entries (8 production, 2 test) and 4 cycle entries; they are not four independent confirmed root causes.

# Acceptance and evidence

A table per finding: rule, `from`, `to`, production/test, runtime/type-only, file/symbol, severity, exact evidence, proposed minimal change, regression risk and verified check output if executed. No unsupported claim of a clean architecture.

# Security

Static analysis is permitted in read-only mode; never modify policy, delete known violations, or loosen gates without approval.
