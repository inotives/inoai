---
id: BL-0083
title: connections validate should say the file is ignored on homes that ignore it
type: bug
status: open
created_at: 2026-12-18T23:12:40Z
source: IP-0013 T-0002 review round 1 (Pre-existing)
promoted_to: null
---

# BL-0083: connections validate should say the file is ignored on homes that ignore it

## Description

On `codex`, `opencode`, `openai-compatible`, and `antigravity` homes, `inoai connections validate` checks `connections.json` with the Claude rules and prints "inoai connections file is valid", without saying that the runtime ignores the file.

## Reproduction

- Steps to reproduce: 1. A home with `AGENT_PROVIDER=codex` and a valid `connections.json`. 2. Run `inoai connections validate`.
- Expected: the output says the file is valid and also that this provider ignores it (the startup warning text).
- Actual: only "inoai connections file is valid: <home>/connections.json (N connections)".

## Context and evidence

- Found as Pre-existing in IP-0013 T-0002 review round 1. `inspectConnections` in `src/inoai/connections/connections-file.ts` reads `AGENT_PROVIDER` since IP-0013 and could add the warning.

## Discussion

- None yet.

## Open questions

- None.
