---
id: BL-0067
title: Classify blocked tool calls with a flag instead of text matching
type: idea
status: open
created_at: 2026-12-01T13:31:47Z
source: IP-0010 T-0005 reviewer handoff
promoted_to: null
---

# BL-0067: Classify blocked tool calls with a flag instead of text matching

## Description

The `openai-compatible` runtime counts blocked tool calls for the denial note by matching tool results against a `blockedToolTexts` set of exported `toolText` constants (`openai-compatible-runtime.ts`). A new blocked refusal added to `local-tools.ts` without a matching set entry would be under-counted. An additive `blocked: true` flag on `ToolDecision`, and on the approved-write result, would make the classification explicit. Seven of the ten blocked texts also lack a direct unit test.

## Context and evidence

- The IP-0010 T-0005 reviewer handoffs 1 and 2 (local workflow records).

## Discussion

- [2026-12-01] Captured by the project-manager. The reviewer judged it acceptable for V1: only the user-facing note could under-count, and no safety behaviour depends on it.

## Open questions

- None
