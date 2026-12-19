---
status: accepted
---

# Connections on anthropic-api homes through Anthropic's MCP connector; not on antigravity homes

The owner asked to extend connections (ADR 0032) to the `anthropic-api` and `antigravity` runtimes (IP-0013). `anthropic-api` homes now use their `connections.json` in chat Turns and Task Runs through Anthropic's server-side MCP connector. `antigravity` homes still ignore the file: `agy` has no per-run way to add MCP servers.

## anthropic-api: Anthropic's server-side MCP connector

Each request sends `mcp_servers` (URL, name, and bearer token) and one `mcp_toolset` per connection in `tools`, with the beta `mcp-client-2026-09-15`. Anthropic's servers connect to the MCP server. Nothing runs on the owner's machine.

This was chosen over an inoai-owned MCP client and tool loop. A local client would support `stdio` servers and any header, and keep tokens local, but it needs a new MCP dependency and a tool loop in a runtime that ADR 0030 kept tool-free. The human chose the connector.

This supersedes ADR 0030 Q3 ("no MCP servers") for MCP only. The runtime still has no local tools.

### File rules on an anthropic-api home (D4)

The connector reaches only public HTTP servers and takes only a bearer token. So on an `anthropic-api` home, the file is invalid when it has:

- a `stdio` connection: `connection "<name>" is stdio; Anthropic API homes support only http connections`;
- a `url` not written starting with `https://`: `connection "<name>" url must be written starting with https:// on Anthropic API homes`. The check runs on the text as written, so a URL that is wholly a `${NAME}` reference is refused and the scheme never comes from `.env`;
- a header other than one `Authorization` (name in any letter case) whose value is exactly `Bearer ${NAME}`.

The filled-in token becomes `authorization_token`. All ADR 0032 rules still apply: references, refused keys, literal secrets, and fail-closed handling. Startup refuses an invalid file, and a Turn or Task Run fails with `reason=connections_invalid`. `inoai connections validate`, `/inoai status`, and the UI apply these rules for an `anthropic-api` home. The CLI reads the provider from `.env`; the UI and the status line take it from the home's configuration or newest Session.

**Upgrade note.** An `anthropic-api` home whose `connections.json` was ignored before this change is now checked. A `stdio` connection or any other violation refuses startup.

### Tools frozen per thread (D5)

On a Session's first Turn, one `mcp_toolset` per connection is frozen after the web tools in the Session's `toolsJson` (`agent_history_sessions`), as the system prompt and web tools already are (ADR 0030 R2). The frozen toolset holds only the connection name and its allow config, never a URL or token.

Changing a thread's tool list can fail the preserved-thinking prefix check with a 400 error on `claude-opus-5-5` and later models. So:

- Later Turns resend the frozen tools unchanged. A change to a connection's `allow` list applies only to new threads or after `/inoai reset`. A connection added to the file applies only to new threads.
- Each request builds `mcp_servers` for exactly the frozen names, from the current file. A rotated token or a changed URL applies from the next Turn.
- If a frozen connection is no longer in the file, the Turn fails before any request with the failure kind `connections_changed` (not replay-safe): `This thread's connections changed in connections.json. Use /inoai reset to start a new session with the current connections.` A Task Run follows the `history_unreadable` pattern: the run fails, the schedule stays, and the notice goes to the Task thread and `result.md`. A Task's Session is resumed across runs, so a recurring Task freezes on its first run.
- A connection changed to `stdio` makes the whole file invalid under D4, so that Turn fails with `connections_invalid`.
- Threads started before this change have no toolsets. They get connections only after `/inoai reset`.

`mcp_servers` is never stored, logged, or put in an Event. Every request of a Turn with frozen toolsets, continuations included, sends the MCP beta beside any refusal-fallback beta.

### Allow lists (D3)

A list becomes `default_config: {enabled: false}` plus `configs: {<tool>: {enabled: true}}`. `"all"` becomes a toolset with no config. An empty list becomes `default_config: {enabled: false}`, so no tool runs.

### History

`mcp_tool_listing`, `mcp_tool_use`, and `mcp_tool_result` blocks are stored raw in `agent_history`, like web results. Replaying the `mcp_tool_listing` block makes the API reuse the recorded tool list instead of asking the server again, so a server that changes its tools does not change a thread's tools. On replay, an unmatched `mcp_tool_use` before a final `fallback` block is left out, like an unmatched `server_tool_use` (ADR 0030).

**Accepted limit.** MCP tool results are stored unmasked, because changing a stored block would break replay. They are third-party data, like web results.

### Status (D6)

The API does not report whether a server connected. A connection is `connected` when the Turn's replies hold its `mcp_tool_listing` block or an `mcp_tool_result` with `is_error: false`, and `unknown` otherwise. Statuses are recorded for the thread's frozen names only; a connection in the file but not frozen stays `not used yet`. A Turn that fails before the runtime reports (for example `connections_changed`, `session_missing`, or `history_unreadable`) records no status, unlike a Claude home, where every connection is then recorded as `unknown`. Later Turns replay the recorded tool list, so a connection that the model does not call in a Turn is `unknown` for that Turn.

On non-Claude homes an `unknown` status adds no reply note and no `## Connections` line, because it would appear on almost every Turn. `failed` and `needs_auth` still add their notes. Claude homes are unchanged.

### Failures (D8)

The IP-0013 live check showed that the API refuses a request before streaming when it cannot use a connection's server: HTTP 400 `invalid_request_error` with a message that starts `mcp_servers[<i>] '<name>': Connection error while communicating with MCP server.` When `<name>` is one of the Turn's connections, the Turn fails as a non-replayable `pre_start` failure with the fixed notice `Connection <name> could not be reached or rejected its credentials; check connections.json and .env.`, and that connection's status is recorded as `failed`. Nothing ran, so the worker does not drop to global FIFO and the request is not retried. Only the connection name is read from the error; no API text reaches the notice. The mapping covers only a request that has streamed nothing yet; the same error on a `pause_turn` continuation stays `uncertain`. A Task Run that meets it fails with the generic Task failure message, and only the recorded `failed` status names the connection. Any other 400 keeps ADR 0030's mapping: the generic `uncertain` failure, which drops the worker to global FIFO until restart (BL-0085).

The live check also showed that the API accepts a toolset with no enabled tools (an empty `allow`). How the API reports a rejected token was not seen: the public server used for the check ignores tokens.

### Data flow

The bearer token goes to Anthropic in each request body. Tool inputs and results pass through Anthropic, and the MCP connector is not eligible for zero data retention. The token never goes in argv, SQLite, logs, Discord, Events, or UI data.

## antigravity: not supported

`agy` 1.6.1 refuses `mcpServers` in its per-run `--settings` (`Error: --settings: unknown setting "mcpServers"`), and also refuses `mcp`, `mcpControls`, and `catalogMcpServers`. Its documentation names only the global `~/.gemini/config/mcp_config.json` and plugin `mcp_config.json` files as MCP sources, and inoai never edits the owner's `agy` configuration (ADR 0034). So `antigravity` homes keep ignoring `connections.json` with the standard warning. The `agy acp` server's `session/new` accepts `mcpServers` in the ACP specification; that route is backlog item BL-0082.

## Consequences

- An `anthropic-api` home can use public https MCP servers with a bearer token in chat Turns and Task Runs.
- Connection edits apply per thread on `anthropic-api` homes, not per Turn as on Claude homes. Owners use `/inoai reset` to pick up allow-list changes in an existing thread.
- `stdio` servers, custom headers, and OAuth stay Claude-only.
- Codex, OpenCode, `openai-compatible`, and `antigravity` homes ignore the file. The warning now reads: `connections.json is ignored; connections are supported only on Claude and Anthropic API homes in this version.`
