---
id: BL-0081
title: OpenCode Task Run cannot be cancelled after its session is rebound
type: bug
status: open
created_at: 2026-12-18T15:57:48Z
source: IP-0012 T-0002 independent review (Pre-existing)
promoted_to: null
---

# BL-0081: OpenCode Task Run cannot be cancelled after its session is rebound

## Description

`OpenCodeRuntime` tracks an active Turn only under the `inoai-new:` key it was started with. When the first `ses_` ID streams, `TaskRunExecutor` moves `active.sessionId` to that ID and later cancels with it. `cancel(<ses_ id>)` then finds no active Turn and returns, so cancelling a Task Run on a fresh session, or shutting down, does not stop `opencode`. The run continues until it ends or goes idle.

## Context and evidence

- Found by the IP-0012 T-0002 reviewer on 2026-12-18, while reviewing the same bug in the new Antigravity adapter (fixed there by registering the active Turn under both keys).
- Code: `src/inoai/connectors/agent-runtime/opencode-runtime.ts` (`runTurn` active map key, `cancel`), `src/inoai/conversation/task-run-executor.ts` (session event moves `active.sessionId`; `stop` and Task cancel use it).
- Chat is not affected: `ConversationWorker` keeps the original ID.

## Discussion

None yet.

## Open questions

- Fix the same way as `AntigravityRuntime` (active Turn under every key of the session)?
