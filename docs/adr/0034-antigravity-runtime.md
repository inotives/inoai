---
status: accepted
---

# An Antigravity CLI runtime with inoai-set permissions

The owner wanted inoai to drive the Antigravity CLI (`agy`), which is installed and signed in with the owner's Google account (IP-0012). inoai now has a sixth Agent Runtime, `antigravity`. Each Turn runs one headless `agy` process in the project folder. Like the `codex`, `claude`, and `opencode` providers, it uses the owner's own sign-in and no API key. The other runtimes are unchanged.

## How a Turn runs

- inoai runs `agy --input-format stream-json --output-format stream-json --settings <json> -p=` with no shell. The prompt goes on stdin as one `{"event":"user","message":{"content":[{"type":"text","text":…}]}}` line, so it never appears in argv or the process list.
- A new Agent Session starts with no `--conversation` and is rebound to the `conversation_id` of the `init` event, as the OpenCode adapter rebinds to `ses_`. Later Turns pass `--conversation <id>`. An unknown ID (`conversation "<id>" not found`) is `session_missing` and is never recreated or replayed.
- `agy` has no system-prompt flag and may summarize long conversations, so `agent.md` and the Equipped Role are sent as a delimited block before every prompt. `agy` also reads `AGENTS.md` or `GEMINI.md` from the project folder and the owner's global `~/.gemini/GEMINI.md`. Those are the owner's guidance, not inoai's persona.
- The answer is `result.response` when the result is `SUCCESS`, the process exits 0, and the text is not empty. Sign-in and quota errors map to `authentication` and `usage`. Anything else is a non-replayable `uncertain` failure.
- A cancelled Turn gets SIGINT, then SIGKILL after 10 seconds. The active Turn is registered under both its inoai key and its conversation ID, so a Task Run cancelled by its rebound ID still stops.
- Antigravity homes keep the worker's global FIFO. There is no cross-session concurrency probe.

## Permissions come from inoai, per run

`agy` has no headless "normal mode". `agentMode` accepts only `""`, `accept-edits`, `auto`, and `plan`, and `""` behaves as `auto`, which approves workspace writes and "safe" shell commands with no prompt. inoai therefore passes session-only settings with `--settings` on every run. `agy` never saves them, and inoai never edits the owner's `agy` settings, MCP config, or sign-in, and never passes `--dangerously-skip-permissions`.

- **Chat Turns** add `permissions.ask` rules for `write_file(*)`, `command(*)`, `read_url(*)`, `execute_url(*)`, and `mcp(*)`. `agy` cannot ask headlessly, so it refuses them. Reads stay allowed. Per the `agy` docs, an ask rule beats the owner's own allow rules and holds even under a global `always-proceed`. The live checks probed `write_file` and shell only; `always-proceed` was not probed. `ANTIGRAVITY_MODE=accept-edits` sets that mode and drops the write rule; `ANTIGRAVITY_MODE=auto` sets `auto` and drops all ask rules.
- **Task Runs** pin `toolPermission` to `request-review`, deny `command(*)`, `mcp(*)`, `read_url(*)`, `execute_url(*)`, and `write_file(<project folder>)` (as configured and as its real path), and allow `write_file(<result folder>)` (its real path), whatever `ANTIGRAVITY_MODE` says. The allow rule matches whole path components, so a sibling folder or `<folder>x` is refused.
- **A Turn without a policy** is read-only: `request-review` and deny `command(*)`, `write_file(*)`, `mcp(*)`, `read_url(*)`, and `execute_url(*)`.
- **Every run** denies `read_file` and `write_file` on the runtime home's `.env`, by its path and its real path. Startup also refuses an Antigravity home whose working folder is or contains the runtime home, with the same check as Claude homes (IP-0011 T-0005).

Refused tools are counted from tool steps whose error starts with `permission check failed` and from the stderr auto-denial lines, and reported through the existing denial notifier. When `agy` refuses a tool it ends the headless turn with no answer. Such a Turn is a non-replayable `uncertain` failure, but it shows a fixed notice that names the cause and the `ANTIGRAVITY_MODE` opt-in instead of the generic "can't confirm" notice.

## Memory Review

Antigravity homes run the daily Memory Review. Each review runs `agy` in a fresh temporary folder, removed afterwards, with no `--conversation`, the review instructions before the prompt, and every tool denied (`command`, `write_file`, `read_file`, `read_url`, `execute_url`, `mcp`, and the `.env`). Any tool step fails the review closed. `agy` has no "do not save" flag, so each review leaves one hidden headless conversation in the owner's `agy` history.

## Limits

- `agy` treats the system temporary folder like the workspace in `auto` mode, so a Task Run can write there.
- Whether session `--settings` rule arrays merge with or replace the owner's global arrays is not documented and was not probed, because that needs a change to the owner's `agy` settings. If they merge, a global `write_file` allow rule can widen what a Task Run may write. If they replace, each run drops the owner's own global deny and ask rules for that run. Either way inoai's own rules apply.
- A request that makes the agent reach for a refused tool fails the whole Turn or Task Run, even when the agent could have answered without it. A Task Run then fails with the generic Task failure. Skill scripts need the shell, so on Antigravity homes they end the chat Turn unless `ANTIGRAVITY_MODE=auto`.
- The behaviour of a signed-out headless run is not proven. Startup's `agy login --status` check is the guard.
- Connections (`connections.json`) are ignored with the standard warning. `agy` keeps using the owner's own MCP config. `agy` refuses `mcpServers` in `--settings`, so there is no per-run way to add servers ([ADR 0035](0035-connections-on-api-and-antigravity.md)).
- No ACP server mode, `--sandbox`, remote agents, or projects.

This was chosen over these alternatives:

- **Keep `agy`'s headless default (`auto`).** Workspace edits and "safe" commands would run from Discord with no approval.
- **Deny rules for chat.** Headlessly they act the same as ask rules. Ask rules state the intent, "needs the owner's approval", so a later mode that can relay approvals would ask instead of block.
- **The `agy acp` server with per-call approvals.** The docs do not describe `session/request_permission` for it, and print mode is enough for V1.
