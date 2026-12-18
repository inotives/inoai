# IP-0001 progress

Plan: [README.md](README.md) · Tasks: [tasks.md](tasks.md)

Append-only: add entries at the end with a UTC time; never rewrite an earlier
entry. Use only the entry kinds that happen. Keep entries short; the diff and
commits hold the detail.

## 2026-01-01T00:00:00Z — plan approved

- Plan commit: `abc1234`. This entry is committed with the first task, since
  a commit cannot hold its own SHA.
- Or, with an ignored workspace: `not committed`; sha256 of the approved
  `## Acceptance checks` and `## Verify` sections, with every `[x]` read as
  `[ ]`: `<hash>`, computed with `<how>`.
- Tasks: T-0001 to T-0004. Per-task review: T-0001.

## 2026-01-01T00:00:00Z — T-0001 done

- Changed: `src/example.py` — what changed, one line per file or area.
- Checks: `pytest tests/test_example.py` (passed).
- Built by: main agent, or a subagent and why (own context, parallel with T-0002).
- Commit: `def5678`. Backlog: BL-0003, or none.

## 2026-01-01T00:00:00Z — review round 1: T-0001 (or: feature)

- Stamp: review: independent (fresh-context subagent), self-verified, or skipped.
- Diff: `abc1234..def5678`.
- VERDICT: CHANGES_REQUESTED, or APPROVED.
- Important: `src/example.py:42` — finding and the class of bug, or none.
- Nit: finding, or none.
- Pre-existing: finding → BL-0004, or none.
- Reran: `pytest tests/test_example.py` (passed) — why it doubted the evidence, or none.

## 2026-01-01T00:00:00Z — verify

- Commit verified: `9abcdef`. Commands, read from plan commit `abc1234`: `make e2e`.
- Result: passed. Evidence: summary of the output, or where the log is.
- Manual checks: method and result, or none.

## 2026-01-01T00:00:00Z — blocked: T-0002

- Needed from the human: the decision or action.
- Why: what it changes. Options: A (recommended), B.

## 2026-01-01T00:00:00Z — human response: T-0002

- Human: > quoted reply, or a labelled paraphrase.
- Verified: what the agent checked itself, or `not verified`.
- Resolution: what happens next.

## 2026-01-01T00:00:00Z — accepted

- Human: > quoted acceptance.
- Review stamp: independent. Verify: passed. Backlog captured: BL-0005.
