---
id: BL-0082
title: Connections on antigravity homes through agy acp
type: idea
status: open
created_at: 2026-12-18T23:12:40Z
source: IP-0013 T-0001 probe
promoted_to: null
---

# BL-0082: Connections on antigravity homes through agy acp

## Description

`antigravity` homes ignore `connections.json`. `agy` print mode has no per-run way to add MCP servers, and inoai never edits the owner's `agy` configuration. The `agy acp` (Agent Client Protocol) server may offer one: the ACP specification's `session/new` takes `mcpServers`.

## Context and evidence

- IP-0013 T-0001 (2026-12-19, `agy` 1.6.1): `--settings` with `mcpServers` exits before any model call with `Error: --settings: unknown setting "mcpServers"`; `mcp`, `mcpControls`, and `catalogMcpServers` are refused the same way. `agy`'s docs name only the global `~/.gemini/config/mcp_config.json` and plugin `mcp_config.json` as MCP sources. ADR 0035 records the decision.
- ADR 0034 rejected ACP mode for V1 because its permission requests are undocumented. Moving Antigravity Turns to ACP would change how every run is started and how inoai's permission rules are applied.
- Open checks for a plan: whether `agy acp` honours `mcpServers` in `session/new`, whether those servers add to or replace the owner's global servers, whether they stay private to the session (the shared local server), and whether ACP accepts the session permission rules ADR 0034 relies on, including allowing only listed `mcp(<server>/<tool>)` tools beside ask or deny rules for the owner's other servers.

## Discussion

- None yet.

## Open questions

- Is ACP worth it for Antigravity connections alone, or only with other ACP benefits (per-call approvals)?
