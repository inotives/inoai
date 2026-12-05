---
id: BL-0077
title: Check the shape of replayed anthropic-api history rows
type: idea
status: open
created_at: 2026-12-05T01:59:11Z
source: IP-0011 T-0004 worker and reviewer handoffs
promoted_to: null
---

# BL-0077: Check the shape of replayed anthropic-api history rows

## Description

IP-0011 T-0004 maps an unparseable `agent_history` row to `history_unreadable`, with a reset notice. `anthropic-api` checks only that a row parses as JSON, not its shape. `openai-compatible` checks both. A parsed but wrong-shape row still reaches the Anthropic API and fails there as `pre_start` (not replay-safe) or `uncertain`, so the owner gets no reset hint. Add a shape check for content blocks, as `openai-compatible` does.

## Context and evidence

- IP-0011 T-0004 worker handoff 1 and reviewer handoff 1 (local workflow records).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0004 follow-ups.

## Open questions

- None
