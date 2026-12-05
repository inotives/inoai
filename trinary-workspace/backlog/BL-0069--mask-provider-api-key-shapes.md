---
id: BL-0069
title: Mask NVIDIA and other provider API key shapes in tool output
type: bug
status: promoted
created_at: 2026-12-01T14:05:45Z
source: IP-0010 T-0007 review and feature acceptance
promoted_to: IP-0011
---

# BL-0069: Mask NVIDIA and other provider API key shapes in tool output

## Description

`secretValue` (`src/inoai/conversation/prompt-context.ts`) masks `Bearer` tokens, `sk-` and `gh[opurs]_` keys, JWTs, and PEM blocks. It does not match NVIDIA NIM keys (`nvapi-…`) or other provider key shapes. On an `openai-compatible` home, a key in approved shell output or in a readable file is therefore sent to the endpoint and stored verbatim in `agent_history`. The approval card preview rule does not refuse it either. ADR 0033 and INSTRUCTIONS document this gap.

## Reproduction

- Steps to reproduce:
  1. On an `openai-compatible` home, approve `run_shell` for a command that prints a string such as `nvapi-` followed by 40 characters (for example, from a non-protected file).
- Expected: the value is masked as `[redacted]` before the model and history see it.
- Actual: the value is sent and stored unmasked.

## Context and evidence

- The IP-0010 T-0007 reviewer handoffs (local records), ADR 0033 "Masking", and INSTRUCTIONS "Secrets in SQLite".

## Discussion

- [2026-12-01] Captured by the project-manager at IP-0010 acceptance. The owner decides whether to fix it before merging.
- [2026-12-05] Promoted to IP-0011 (security and hardening) by owner choice during backlog triage.

## Open questions

- Which key shapes to add (`nvapi-`, `sk-ant-`, `AIza`, `xox[bp]-`, AWS `AKIA`), and with what minimum lengths?
