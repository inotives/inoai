---
id: BL-0079
title: Ollama agent-runtime provider
type: idea
status: open
created_at: 2026-12-11T22:42:20Z
source: human request
promoted_to: null
---

# BL-0079: Ollama agent-runtime provider

## Description

Add a full `ollama` agent-runtime provider (`AGENT_PROVIDER=ollama`) for local LLMs, beside the headless CLI providers (`codex`, `claude`, `opencode`) and the API-key providers (`anthropic-api`, `openai-compatible`). It needs its own adapter, configuration keys, ADR, tests, setup option, and UI label. Plan it as a trinary-agents feature, not a rapid feature.

## Context and evidence

- Raised during RF-0003 (visible runtime home names) on 2026-12-12 and kept out of that scope.
- Today an `openai-compatible` home already reaches Ollama: base URL `http://localhost:11434/v1`, no API key (loopback URLs need none; `src/inoai/agent-instance/config.ts`). It uses inoai's own tool loop and Discord approvals (ADR 0033).
- A dedicated provider must justify itself against that path. Candidate reasons: native `/api/chat` features (model pull/list, `keep_alive`, context size `num_ctx`), model discovery in setup, Ollama-specific errors and health.

## Discussion

- [2026-12-12] Human: "next we will be building local-llm thru ollama provider as new provider options." Human chose "Full `ollama` provider" over a setup preset on `openai-compatible`, and chose a separate feature over adding it to RF-0003.

## Open questions

- Native Ollama API (`/api/chat`) or its OpenAI-compatible endpoint inside the new provider?
- Which tool loop and approval rules: reuse ADR 0033's local tools unchanged?
- Local-only (loopback) Ollama, or also a LAN Ollama host?
- Model management: should setup or the CLI pull models, or only list installed ones?
- How to handle models without tool-calling support?
