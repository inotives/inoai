---
id: BL-0066
title: Malformed API history retries without reset guidance
type: bug
status: promoted
created_at: 2026-12-01T13:26:44Z
source: IP-0010 T-0005 reviewer handoff
promoted_to: IP-0011
---

# BL-0066: Malformed API history retries without reset guidance

## Description

The `anthropic-api` and `openai-compatible` runtimes fail with a replay-safe `pre_start` when a stored `agent_history` row cannot be parsed. `runRuntimeTurn` retries 3 times and then shows the generic "Please send a fresh request" text. Every later Turn in that thread fails the same way. The owner gets no hint to run `/inoai reset`.

## Reproduction

- Steps to reproduce:
  1. In a test store, append an `agent_history` row with invalid `content_json` for an active Agent Session.
  2. Send a message in that thread.
- Expected: a fixed notice tells the owner to use `/inoai reset`, and the Turn is not retried pointlessly.
- Actual: 3 retries, then the generic failure notice, and the same result on every later Turn.

## Context and evidence

- The IP-0010 T-0005 reviewer handoff (local workflow record).
- `anthropic-api-runtime.ts` `prepare` and the `openai-compatible-runtime.ts` replay.

## Discussion

- [2026-12-01] Captured by the project-manager from the T-0005 review follow-ups.
- [2026-12-05] Promoted to IP-0011 (security and hardening) by owner choice during backlog triage.

## Open questions

- Should a malformed history row map to `context_exhausted` (whose notice already suggests reset), or to a new fixed notice?
