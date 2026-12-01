# Pliegos — Codex Engineering Instructions

## Product and current baseline

Pliegos is a Colombian public-procurement intelligence product. Its MVP discovers SECOP II opportunities, ranks them against contractor profiles, explains matches, tracks changes and deadlines, and helps users understand participation requirements. Document extraction, grounded analysis, and RAG are **conditional on demonstrated feasibility and approved scope**, not features to assume complete.

Sources of truth: `https://github.com/BramBit/Pliegos` for code, build, dependencies and test evidence; Notion `PLIEGOS` for approved requirements, architecture, backlog and milestones. The last audited baseline is `de4fdabc14a58ce3269fc1d5d792619204395c89`; **always identify the actual current SHA** before making a claim. Classify findings as **Verified**, **Inferred**, **Unverified**, or **Proposed**. A document or historical CI result is not proof of working software today.

**Current layout (before ENG-01):** The NestJS backend and its `package.json`, `src/`, `scripts/`, `migrations/`, `tsconfig.json`, `Dockerfile`, `docker-compose.yml`, `openapi.json`, and test configuration live at the **repository root**. `src/test/api-e2e.spec.ts` is an existing API test. `backend/` and `frontend/` DO NOT exist yet; never use those paths as though they do. `pnpm-workspace.yaml` exists but currently has no `packages` listing.

**Approved future target (not yet implemented):** root pnpm workspace with `backend/` (existing app moved under ENG-01) and `frontend/` (framework not selected), with shared configuration only where justified. Do not make this migration as part of FE-02 or an unrelated task. Once ENG-01 is approved and completed, reconcile this document and install the additional scoped templates provided separately.

## Task and authorization contract

- Work on **one explicitly approved backlog task at a time**. Read its acceptance criteria and relevant ADRs, then inspect current source and `git status --short` / `git rev-parse HEAD` before planning.
- Investigation is read-only by default. Propose the smallest defensible change and wait for approval before implementing. Do not start parallel agents unless explicitly requested and genuinely useful.
- Never create branches, commits, pushes, PRs, merges, releases, deployments, external writes, or Notion updates without authorization for the specific action. Preparing a PR description is not opening a PR.
- Never run destructive operations, migrations against unknown databases, remote API synchronization, costly LLM calls, installs, or data-modifying tests without approval and a verified isolated environment.
- Respect user cancellation and report blockers. Do not loosen safety gates, use `--yolo`, or bypass sandbox restrictions to make progress.

## Engineering conventions (actual stack)

- The currently installed project describes **NestJS 12, TypeScript 5.9, PostgreSQL/pgvector, Redis/BullMQ, Zod, pnpm**. Check actual manifests and lockfile; never invent commands. Use pnpm (current `packageManager`: `pnpm@12.4.2`), not npm/yarn for project changes.
- Preserve DDD, explicit domain entities/value objects, application use cases, ports, and infrastructure adapters. Domain must not import infrastructure or framework-specific modules. Application should depend on contracts rather than concrete persistence, security adapters, or HTTP response translation. Keep composition and dependency injection at module/bootstrap boundaries.
- Apply SOLID pragmatically, not as an excuse for new layers or indirection. Prefer cohesive, typed modules, small diffs, descriptive names, and no speculative abstractions. Do not introduce a new ORM, queue, database, or frontend framework without a decision.
- Preserve strict TypeScript checks. Avoid unvalidated external input, `any`, unjustified assertions, non-null assertions, and swallowed errors. Distinguish HTTP DTOs, domain types, database rows, queue payloads, and API contracts. Validate external boundaries (SECOP, HTTP, env, DB, AI outputs).
- Security: never leak secrets, tokens, contractor PII, or logs with sensitive data. Preserve roles, ownership checks, JWT/refresh lifecycle, rate limits, input validation, and safe error reporting. Review auth and resource authorization for each affected flow.
- SQL and migration changes require integrity, transaction, lock, rollback and idempotency review. Preserve existing migration history and API/worker separation. Never edit an applied migration in place. Confirm SECOP throttling and external data assumptions; don't call external sources during a routine test.
- Existing API contract sources: `openapi.json`, `src/setup-swagger.ts`, current controllers/DTOs, `api.http`. Compare behavior and schema for affected endpoints; do not silently change response status, error envelopes, authorization or DTOs. Frontend must consume approved API contracts rather than invent matching models.

## Tooling and testing boundaries

- **Currently active:** ESLint/Prettier (`pnpm lint`, `pnpm format:check`), TypeScript (`pnpm exec tsc --noEmit`), dependency-cruiser (`pnpm check:arch`, `pnpm check:arch:all`) and Jest (`pnpm test`, `pnpm test:cov`) are declared at the root. Use them only when the environment and permissions allow.
- **Future only:** Biome is approved as the target for ENG-02, but is not installed or wired up. Do not invoke `biome ci` as a current project command or remove ESLint/Prettier. `dependency-cruiser` has known violations; `check:arch` ignores the baseline while `check:arch:all` reports it. Do not claim a clean architecture based solely on a baseline-suppressed check.
- Test categories are unit, integration, functional/API contract and E2E. Some Jest tests interact with PostgreSQL/Redis; `pnpm e2e` is a separate full-flow script with external dependencies. Read relevant test source and provision a disposable environment before running them. Never assert tests passed unless their output was actually observed.
- **CRITICAL: DO NOT execute `pnpm verify` automatically.** `scripts/verify.ts` explicitly executes `DROP DATABASE IF EXISTS pliegos_verify WITH (FORCE)`, creates that database, runs other environment-dependent checks, and may write files. Require separate approval, a disposable database and reviewed connection strings before any use. Likewise `pnpm db:migrate` and `pnpm db:init` modify database state.
- File, code and tooling changes need appropriate negative tests as well as positive results where applicable. Record actual commands, exits, logs, prerequisites and reasons any check was not run.

## Code review, PRs, and definition of done

1. Confirm task ID, scope, accepted requirements, branch, HEAD SHA and base SHA.
2. Trace the affected use cases, data paths and contracts; identify risks and dependencies. Suggest minimal implementation before any authorized edit.
3. After authorized changes, report exact modified paths; show static checks, relevant tests, contract/migration validation and CI evidence when available. Compare to pre-change baseline; distinguish pre-existing failures from introduced regressions.
4. Review correctness, SOLID/hexagonal boundaries, typing, data integrity, auth/permissions, SECOP/AI outputs, observability, deployment risk and test quality. Verdict: `Approved`, `Approved with Observations`, or `Changes Required` with evidence; this is **not** permission to merge.
5. Do not mark anything `Done` solely because implementation or PR exists. Done requires acceptance criteria, reproducible checks, no known blocker, authorized integration, and evidence linked to task/PR/commit/milestone. Notion updates require separate approval.
6. Final report format: **task / SHA / scope / Verified findings / Inferred risks / Unverified items / Proposed next actions / checks run and outcomes / authorization still needed**.

## Specialist workflows

Use `$git-workflow` for the local Git lifecycle, including branch naming, selective staging, commit messages and attribution. For new implementation tasks, obtain specific authorization and create the task branch before editing. Use `$pull-request` for the PR proposal, presentation and review follow-up. Each Git or GitHub mutation requires authorization for that action.

Use a relevant repository skill explicitly (`$skill-name`) or when its trigger precisely matches. Skills explain procedures; these instructions take precedence for scope and approval. Three optional specialists are available as `.codex/agents/*.toml`: `backend-engineer`, `frontend-engineer`, `test-engineer`. Do not spawn specialists merely because they exist; one primary session is the default. The project sandbox and approval policy also apply to subagents.
