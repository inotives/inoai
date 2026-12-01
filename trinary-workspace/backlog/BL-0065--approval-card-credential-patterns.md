---
id: BL-0065
title: Approval card secret check misses some credential forms
type: idea
status: open
created_at: 2026-12-01T12:58:59Z
source: IP-0010 T-0004 reviewer handoff
promoted_to: null
---

# BL-0065: Approval card secret check misses some credential forms

## Description

IP-0010 decision B3 checks approval card text with the value-shaped `secretValue` pattern plus the Codex flag, URL, and `-u` rules. That choice lets ordinary code be approved. As a result, commands such as `curl -H 'Authorization: Basic …'` and `PASSWORD=hunter2 ./deploy` reach the owner-only Discord card. AGENTS.md says to keep secrets out of Discord.

## Context and evidence

- The IP-0010 T-0004 reviewer handoff (probe confirmed).
- IP-0010 decisions B3 and D11.

## Discussion

- [2026-12-01] Captured by the project-manager. The current behaviour is the accepted B3 trade-off. Revisit it with the owner.

## Open questions

- Should commands (not diffs) also be checked against a broader keyword pattern, such as `Authorization:` and `*PASSWORD=` assignments, and fail closed?
