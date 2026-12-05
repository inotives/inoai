---
id: BL-0078
title: Refuse a containing Claude working folder at setup; document the offline CLI effect
type: idea
status: open
created_at: 2026-12-05T02:11:59Z
source: IP-0011 T-0005 worker and reviewer handoffs
promoted_to: null
---

# BL-0078: Refuse a containing Claude working folder at setup; document the offline CLI effect

## Description

IP-0011 T-0005 refuses a claude home, at validate and at startup, when its working folder is the runtime home or contains it. Three gaps are left:

- `inoai setup` (`createAgent`) still accepts such a working folder for a claude agent. The error then shows only at the first `inoai start`. Setup should refuse it with the same message.
- On a stopped claude home that would be refused, the offline `memory`, `role`, and `allowlist` CLI paths also fail, because they go through `start()`. INSTRUCTIONS does not say so.
- Some shared test fixtures now set `PROJECT_DIRECTORY` for non-claude providers too, so they no longer exercise the default `project_path`.

## Context and evidence

- IP-0011 T-0005 worker handoff 1 and reviewer handoff 1 (local workflow records).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0005 follow-ups.

## Open questions

- None
