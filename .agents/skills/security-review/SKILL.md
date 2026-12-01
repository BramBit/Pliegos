---
name: security-review
description: Assess approved Pliegos authentication, authorization, token, API, data, logging, SECOP or external-integration changes for security risks. Use for threat-focused review, not intrusive testing or automatic remediations.
---

# Purpose and trigger

Provide threat-focused, evidence-based review of sensitive backend changes, third-party integrations or release gates; coordinate with architecture-audit when the issue also violates dependency direction.

# Do not use

Not for exploitation against real services, unauthorized fuzzing, running credential tests on production, scanning external tenants, secrets extraction or replacing comprehensive security audits. Do not automatically patch code.

# Procedure

1. Record task/SHA and assets, trust boundaries, affected users, roles and resources. Inspect actual guards, controllers, decorators, ownership checks, DTO parsing, session/refresh-token lifecycle, logging and environment loading.
2. Review authentication (JWT verification, revocation, replay), authorization (role + resource ownership, default deny), rate limits, input/output sanitization, query parameters, error leakage, SSRF/SECOP URLs, SMTP, queues and secret handling as applicable.
3. Cross-check code against the approved requirements and relevant tests; distinguish confirmed vulnerabilities, plausible risks and unverified conditions.
4. Specify minimal mitigation and negative tests (forbidden role, wrong owner, stale/replayed token, invalid input). Do not execute attacks or data-changing tests absent explicit authorization and safe test resources.
5. Return severity, impact, exploit preconditions, evidence, test plan and residual risk. Security blockers require `Changes Required` in a PR review context.

# Verified commands and limits

Inspect `src/modules/auth/`, `src/modules/profile/`, `src/modules/shared/infrastructure/http/` in the **current** root layout. Current root `pnpm exec tsc --noEmit`, `pnpm lint`, `pnpm test` exist; execution of tests requires isolated environment. There is **no current dedicated security scanner script** in the baseline package.

# Acceptance and evidence

Per finding: classification (Verified/Inferred/Unverified/Proposed), affected file/symbol, severity, threat/impact, reproduction in a permitted environment or reason not executed, mitigation, regression test and risk after mitigation. Identify unknown dependencies explicitly.

# Security

Never disclose, copy or log secret values. Do not trigger external paid API, SECOP traffic, emails, production DB actions or credential workflows by default.
