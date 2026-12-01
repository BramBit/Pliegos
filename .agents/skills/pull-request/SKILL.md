---
name: pull-request
description: Prepare an evidence-backed pull request for an already approved and implemented Pliegos task. Use for PR readiness, description and review handoff; not for opening, pushing or merging a PR without explicit permission.
---

# Purpose and trigger

Prepare a minimal, traceable PR proposal for an **approved** task with code changes already authorized and made. Can also evaluate whether a branch is ready for PR; does not implement the task or perform review approval.

# Do not use

Do not use for speculative changes, initial audits, auto-creating branches, commits, pushes, PRs, merges, releases, or closing Notion tasks. No GitHub writes without specific authorization.

# Procedure

1. Read task ID, description, acceptance criteria, dependencies and affected API contracts from approved sources.
2. Confirm `git rev-parse HEAD`, `git status --short`, base reference and actual branch. Determine exactly which changes belong to the task; call out unrelated modifications.
3. Inspect the diff, touched tests, security impact, migrations and compatibility. Identify missing checks rather than claiming they passed.
4. Prepare a proposed PR title/body with: objective, scope, files/components, acceptance-criteria mapping, backward compatibility, security and data risks, commands **actually** executed and their results, limitations, reviewer checklist and rollback considerations.
5. Wait for separate approval for commit/push/PR creation. After an authorized PR exists, record its URL, head/base SHAs and CI evidence. Do not merge or update Notion without distinct permission.

# Verified commands and limits

`git rev-parse HEAD`, `git status --short`, `git diff --stat`, `git diff --check` are safe local inspection commands (verify target worktree). Current root package scripts: `pnpm lint`, `pnpm format:check`, `pnpm exec tsc --noEmit`; **running them depends on environment and sandbox**. `pnpm test` may access services, so requires isolated fixtures. No PR creation script is declared by the current project.

# Acceptance and evidence

Output a copy-ready PR description, exact task ID, SHA/base, changed paths, criteria→evidence matrix, executed-check output/exit status, unresolved blockers and approval requests. A PR is not a completed task or a merge authorization.

# Security

Do not include tokens, full environment files, credentials or private logs. No writes to GitHub, databases or external systems in this skill unless explicitly approved.
