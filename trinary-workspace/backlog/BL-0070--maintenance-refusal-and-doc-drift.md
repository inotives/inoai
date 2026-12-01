---
id: BL-0070
title: Document the live maintenance refusal and fix doc drift found in IP-0010
type: idea
status: open
created_at: 2026-12-01T14:05:45Z
source: IP-0010 T-0007 worker and reviewer handoffs
promoted_to: null
---

# BL-0070: Document the live maintenance refusal and fix doc drift found in IP-0010

## Description

The IP-0010 docs work found these items outside its scope:

1. `validateMaintenanceDatabase` refuses every live maintenance command, reads included, while a chat Turn, a Task Run, or a Memory Review is processing, or while an approval card is pending. This applies to every provider. AGENTS.md "Live SQLite maintenance" and ADR 0025 describe a busy-timeout wait and do not mention the refusal. Decide whether to document it, or change the behaviour to a real wait.
2. The Non-goals line "Agent-run file edits, commits, mutation-capable commands" in `docs/discord-codex-cli-harness-proposal.md` is out of date.
3. `docs/implementation-phases.md:400` says Task results go to "deployment-root `results/`". The schema doc and ADR 0033 place them under the runtime home.
4. ADR 0033 could spell out two failure mappings: a stream `error` event with no numeric code gives `pre_start` (not replay-safe), and a `protocol` error before output gives `uncertain`.

## Context and evidence

- The IP-0010 T-0007 handoffs (local records), `legacy-database.ts:522-533`.

## Discussion

- [2026-12-01] Captured by the project-manager at IP-0010 acceptance.

## Open questions

- Should live maintenance wait (retry) while work is processing, instead of failing at once?
