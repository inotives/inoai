---
id: BL-0073
title: Remove the tar override when skills allows tar 8
type: idea
status: open
created_at: 2026-12-05T01:10:26Z
source: IP-0011 T-0001 worker and reviewer handoffs
promoted_to: null
---

# BL-0073: Remove the tar override when skills allows tar 8

## Description

IP-0011 T-0001 added `"overrides": { "tar": "^8.0.2" }` to `package.json`, because every `skills` release up to 1.10.1 declares `tar ^7`. The override is safe only while `skills` uses just `tar.x`, `ReadEntry`, `entry.type`, and `entry.size`. On every `skills` upgrade, recheck its `tar` usage. Remove the override once a `skills` release allows `tar` 8 or later.

## Context and evidence

- IP-0011 T-0001 worker handoff 2 and reviewer handoff 1 (local workflow records).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0001 follow-ups.

## Open questions

- None
