---
id: BL-0075
title: Bound the remaining super-linear secretLike cases
type: idea
status: open
created_at: 2026-12-05T01:25:32Z
source: IP-0011 T-0002 worker and reviewer handoffs
promoted_to: null
---

# BL-0075: Bound the remaining super-linear secretLike cases

## Description

IP-0011 T-0002 made `secretLike` linear on hyphenated runs. Two cases are still slow or open:

- The keyword label rule is still quadratic on keyword-dense input: `"x-password".repeat(10_000)` takes about 2 s.
- The `sk-` and `gh[opurs]_` repeats are unbounded (`{12,}`, `{20,}`).

The `secretLike` comment also says "linear time", which overstates it. Bound the repeats, fix the comment, and consider doing this together with BL-0065.

## Context and evidence

- IP-0011 T-0002 worker handoff 1 and reviewer handoff 1 (local workflow records).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0002 follow-ups.

## Open questions

- None
