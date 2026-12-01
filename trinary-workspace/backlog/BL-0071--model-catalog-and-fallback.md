---
id: BL-0071
title: Model catalog file and fallback model for the openai-compatible runtime
type: idea
status: open
created_at: 2026-12-01T15:45:30Z
source: owner request during the IP-0010 live check
promoted_to: null
---

# BL-0071: Model catalog file and fallback model for the openai-compatible runtime

## Description

During the IP-0010 live check, NVIDIA NIM returned HTTP 529 "Service temporarily overloaded" for `moonshotai/kimi-k3.1-pro` again and again. A Turn failed each time. The owner had to edit `OPENAI_COMPATIBLE_MODEL` in `.env` and restart to switch to `mistralai/mistral-large-4-1t-a52b`.

The owner asked for two things:

1. A model list in a YAML file, so switching models is easier.
2. A fallback model: when the primary model fails, the runtime tries the fallback model.

## Context and evidence

- Owner, 2026-12-01: "we should create list of models in yaml file so it is easier to switch. also we can create a fallback model. so in the event of primary model failing, we can try fallback model."
- Live-check probes: Kimi gave 529 after 167 s and after 88 s. `nvidia/nemotron-3-ultra-550b-a55b` sent no headers within 300 s. Mistral Large completed a two-round tool loop. This key lists 30 models.
- Today the model is one `.env` setting (`OPENAI_COMPATIBLE_MODEL`), checked once at startup with `GET /models` (ADR 0033).

## Discussion

- [2026-12-01] Captured by the project-manager from the owner's request. Not part of IP-0010.

## Open questions

- **File format.** YAML needs a parser dependency (AGENTS.md prefers Node built-ins), or a small vendored subset. JSON matches `connections.json`. Which does the owner want?
- **Fallback triggers.** Should only replay-safe failures before any output (429, 529 and other 5xx, network errors, timeouts with no output) trigger a fallback, so approved tool actions never run twice? Or should a mid-Turn switch also be allowed?
- **Scope of a fallback.** Per Turn, per Session, or a cooldown on the failing primary?
- **History across models.** `reasoning_content` is stripped from storage today. Do tool-call ids and message formats replay safely across models?
- **Startup check.** Should every listed model be checked at startup (`GET /models`), with a warning or a refusal when a fallback is missing?
- **Switching.** From Discord, the CLI, or the UI? And should the switch apply to the current Session or to the home?
- **Usage records.** Record which model answered each Turn.
