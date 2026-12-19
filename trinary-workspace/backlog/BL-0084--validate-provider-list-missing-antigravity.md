---
id: BL-0084
title: INSTRUCTIONS npm run validate provider list leaves out antigravity
type: bug
status: open
created_at: 2026-12-18T23:19:37Z
source: IP-0013 feature review round 1 (Pre-existing)
promoted_to: null
---

# BL-0084: INSTRUCTIONS npm run validate provider list leaves out antigravity

## Description

`INSTRUCTIONS.md` (the `npm run validate` paragraph, around line 188) lists the allowed `AGENT_PROVIDER` values as `codex`, `claude`, `opencode`, `anthropic-api`, or `openai-compatible`. `antigravity` is missing; `src/inoai/agent-instance/config.ts` accepts it.

## Reproduction

- Steps to reproduce: read the `npm run validate` paragraph in `INSTRUCTIONS.md`.
- Expected: all six providers listed.
- Actual: `antigravity` is missing.

## Context and evidence

- Found as Pre-existing in the IP-0013 feature review. Doc-only fix.

## Discussion

- None yet.

## Open questions

- None.
