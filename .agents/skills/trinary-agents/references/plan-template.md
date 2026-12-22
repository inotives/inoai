---
id: IP-0001
title: Example feature
status: Draft
branch: feat/example-feature
created_at: 2026-01-01T00:00:00Z
origin: null
---

# IP-0001: Example feature

Origin: [BL-0001](../../backlog/BL-0001--example-idea.md), or `None`.

## Goal

The outcome and how success is recognized.

## Context

The problem, who it is for, the human's words where useful, and what the
repository investigation found.

## Scope

- What this feature delivers.

## Non-goals

- What it deliberately leaves out.

## Design and decisions

- [YYYY-MM-DD] Decision, reason, and who made it.

## Constraints and dependencies

- Constraints, integrations, failure cases, and assumptions.

## Acceptance checks

- [ ] An observable outcome — proved by the verify command, or `manual: <method>`.

## Verify

Fixed at the plan commit. Changing it is a plan change and needs the human's
approval. Prefer commands that run the feature end to end.

```sh
# command(s) that prove the acceptance checks
```

## Risk and review

- Feature review: one fresh-context review of the whole feature before acceptance.
- Per-task review: T-0001 — sets the pattern later tasks copy. List each risky
  task with its reason (auth or permissions, CI workflows, migrations, release
  or install scripts, pattern-setting first task), or write `None`.

## Open questions

- Unresolved decisions, or `None`. The plan is not ready for approval while a
  material one is open.

## Plan approval

- Pending. Then: the human's explicit approval and its UTC time.

## Human acceptance

- Pending. Then: each acceptance decision or change request and its UTC time.
