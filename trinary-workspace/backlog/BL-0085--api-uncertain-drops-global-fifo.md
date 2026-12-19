---
id: BL-0085
title: An uncertain anthropic-api Turn drops the whole home to global FIFO until restart
type: idea
status: open
created_at: 2026-12-18T23:19:37Z
source: IP-0013 feature review round 1 (Pre-existing)
promoted_to: null
---

# BL-0085: An uncertain anthropic-api Turn drops the whole home to global FIFO until restart

## Description

The conversation worker calls `fallbackToGlobal()` after any `uncertain` or `timed_out` Turn, which ends per-Session concurrency until restart. On `anthropic-api` homes a 400 before the stream starts maps to `uncertain` (ADR 0030). Since IP-0013, an unreachable MCP server or a rejected connection token is likely to produce such a 400 on every Turn of the thread that uses it, so one broken connection can serialize the whole home.

## Context and evidence

- IP-0013 feature review round 1. ADR 0035 D8 documents the current behavior. The fallback exists for CLI runtimes, where an uncertain Turn may leave a CLI session running; a rejected API request leaves nothing running.
- Possible directions: map a pre-stream 4xx on `anthropic-api` to a non-uncertain failure kind, or skip `fallbackToGlobal` for API runtimes. Needs the error shape from the live MCP check first.

## Discussion

- [2026-12-19] IP-0013 live check: an unreachable MCP server gives a 400 naming the server; inoai now maps it to a non-replayable `pre_start` with a connection notice (ADR 0035 D8), so that case no longer drops to global FIFO. Other pre-stream 400s still do.

## Open questions

- What does the API return for a rejected MCP token? (An unreachable server is answered: see Discussion.)
