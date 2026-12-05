---
id: BL-0074
title: secretLike matches lowercase asia/akia words as AWS keys
type: bug
status: open
created_at: 2026-12-05T01:25:32Z
source: IP-0011 T-0002 reviewer handoff
promoted_to: null
---

# BL-0074: secretLike matches lowercase asia/akia words as AWS keys

## Description

IP-0011 T-0002 added `(?:AKIA|ASIA)[A-Z0-9]{16}(?![\w-])` to `secretLike` (`src/inoai/conversation/prompt-context.ts`). `secretLike` has the `i` flag, so any 20-character word of letters and digits that starts with `asia` or `akia` matches, for example `asiapacificsalesteam`. Such a word hides a Memory, and refuses a role file, a connections literal, or approval-relay text. `secretValue` is case-sensitive and is not affected.

## Reproduction

- Steps to reproduce: `secretLike.test("asiapacificsalesteam")`.
- Expected: `false`.
- Actual: `true`.

## Context and evidence

- IP-0011 T-0002 reviewer handoff 1 (local workflow record).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0002 review follow-ups.

## Open questions

- Add a digit lookahead in `secretLike` only, `(?=[A-Z]{0,15}[0-9])`? That misses about 3.6% of real AWS key IDs in `secretLike`, but `secretValue` still masks them. Or wait to drop Node 22 and use `(?-i:…)`?
