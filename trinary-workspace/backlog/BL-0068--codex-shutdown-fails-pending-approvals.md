---
id: BL-0068
title: Codex shutdown fails pending approvals instead of leaving them for recovery
type: bug
status: open
created_at: 2026-12-01T13:43:48Z
source: IP-0010 T-0006 worker handoff
promoted_to: null
---

# BL-0068: Codex shutdown fails pending approvals instead of leaving them for recovery

## Description

On shutdown, `ConversationWorker.stop()` (`conversation-worker.ts:187-196`) cancels in-flight Turns and closes the runtime before `app.ts` calls `approvalRelay.close()`. For Codex homes, the Turn cancel marks a pending command approval `failed` at shutdown. The design (and IP-0010 M9 for local tool approvals) leaves pending rows for startup recovery, which edits the card with the neutral notice. The `openai-compatible` relay now closes early to keep this order. The Codex relay does not.

## Reproduction

- Steps to reproduce:
  1. On a Codex home, start a Turn that posts a command approval card.
  2. Send SIGTERM before clicking.
  3. Inspect `approvals` read-only.
- Expected: the row is still `pending`, and startup recovery fails it and edits the card.
- Actual: the row is `failed` at shutdown, and the card may not be edited.

## Context and evidence

- The IP-0010 T-0006 worker handoff (local workflow record).
- ADR 0003; IP-0010 decisions B4 and M9.

## Discussion

- [2026-12-01] Captured by the project-manager. It predates IP-0010 and is out of its scope.
- [2026-12-01] Related, from the IP-0010 T-0006 review: `LocalToolApprovalRelay.offer` checks `closed` before `await createCommandApproval(...)` but not after it (`local-tool-approval-relay.ts:106-109`). A shutdown during that insert registers the request after `close()`, and the Turn cancel then fails the row instead of leaving it pending. The outcome is safe because nothing is approved. Fix: re-check `closed` after the insert.

## Open questions

- Should the Codex relay also close before `worker.stop()`, or should shutdown leave Codex rows pending some other way?
