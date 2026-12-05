---
id: BL-0064
title: Approval cards accept invisible and overlay characters
type: bug
status: promoted
created_at: 2026-12-01T12:58:59Z
source: IP-0010 T-0004 reviewer handoff
promoted_to: IP-0011
---

# BL-0064: Approval cards accept invisible and overlay characters

## Description

The local tool approval card's preview rule (`src/inoai/transport/local-tool-approval-relay.ts`, B3) refuses control and format characters. It does not refuse invisible letter-category characters, such as U+3164 Hangul filler and U+2800 braille blank, or combining overlays such as U+0336. A model could use them to visually disguise part of a command or diff on an owner approval card.

Related cosmetic issue: a click that races an abort gets the transport's generic "Action unavailable. Please try again." reply instead of "This approval request is no longer available."

## Reproduction

- Steps to reproduce:
  1. Call `localToolApprovalCard` with a command that contains U+3164 or U+0336.
- Expected: the preview is refused, as for other unsafe characters.
- Actual: a card is produced, and the characters render invisibly or as overlays.

## Context and evidence

- The IP-0010 T-0004 reviewer handoff (local workflow record), with probes in the session scratchpad.
- ADR 0003 (fail closed on unsafe previews).

## Discussion

- [2026-12-01] Captured by the project-manager from the T-0004 review follow-ups.
- [2026-12-05] Promoted to IP-0011 (security and hardening) by owner choice during backlog triage.

## Open questions

- Should the rule use a narrow deny list (known invisible letters plus combining marks over a threshold), or an allow list of printable scripts?
