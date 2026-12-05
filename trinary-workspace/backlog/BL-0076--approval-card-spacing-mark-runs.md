---
id: BL-0076
title: Approval card mark-run rule refuses Burmese and pointed Hebrew
type: idea
status: open
created_at: 2026-12-05T01:32:59Z
source: IP-0011 T-0003 reviewer handoff
promoted_to: null
---

# BL-0076: Approval card mark-run rule refuses Burmese and pointed Hebrew

## Description

IP-0011 T-0003 refuses approval cards that contain 3 or more combining marks in a row (`\p{M}{3}`). `\p{M}` also counts spacing marks (Mc). So common Burmese syllables such as `ကြို` (Mc + Mn + Mn), and pointed Hebrew with cantillation, are refused, although the decision aimed to keep non-Latin text approvable. Narrowing the rule to `\p{Mn}{3}` would accept these and still block stacked overlay marks. A related option: allow U+FE0F after an emoji base, so emoji such as ❤️ can be approved.

## Context and evidence

- IP-0011 T-0003 reviewer handoff 1, follow-ups 1 and 2 (local workflow record).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0003 review follow-ups.

## Open questions

- Narrow to `\p{Mn}{3}`? Allow VS16 emoji?
