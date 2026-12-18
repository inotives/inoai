---
status: accepted
---

# An OpenAI-compatible API runtime with local tools

The owner wanted inoai to drive a model API from its own code instead of an external agent tool (IP-0010). inoai now has a fifth Agent Runtime, `openai-compatible`. It runs its own agent loop against any OpenAI-compatible `/chat/completions` endpoint, with NVIDIA NIM (`https://integrate.api.nvidia.com/v1`) as the default. It uses Node `fetch` only: no SDK and no new runtime dependency. The model can read the project folder. With an owner click on a Discord card, it can also write files and run shell commands. The Codex, Claude CLI, OpenCode, and `anthropic-api` runtimes are unchanged.

The headless CLIs stay the default. `openai-compatible` is an opt-in: a runtime home uses it only when its owner sets `AGENT_PROVIDER=openai-compatible` and the `OPENAI_COMPATIBLE_*` settings in that home's `.env`. `.env.sample` keeps a CLI provider and leaves the `OPENAI_COMPATIBLE_*` lines commented out. `inoai setup` lists `openai-compatible` last.

This was chosen over these alternatives:

- **OpenCode with a NIM provider.** It works today, but inoai would not own the tool loop, the approvals, or the stored history (D0).
- **Chat only, inoai web tools, or MCP tools.** The owner chose full local agent tools (D1).
- **The `openai` npm SDK.** `fetch` plus a small SSE parser is enough. The SDK would add a dependency and read environment variables.

## Supersedes ADR 0030 Q2 and Q3 for this provider

[ADR 0030](0030-anthropic-api-runtime.md) Q2 says "Anthropic only. No OpenAI, OpenAI-compatible, Bedrock, Vertex, or Foundry runtime." Q3 says no local tools and nothing runs on the owner's machine. This ADR supersedes both for the `openai-compatible` provider only. The `anthropic-api` provider keeps Q2 and Q3: it has no local tools.

## Narrowed V1 boundary

The V1 rule "Codex and Claude never use the OpenAI or Anthropic API" applies to the `codex` and `claude` providers only:

- The `codex` provider still uses only the owner's ChatGPT sign-in. It still removes `OPENAI_API_KEY` and `CODEX_API_KEY` from its child environment.
- The `claude` provider still uses only the owner's Claude subscription sign-in. Its credential guard still refuses API keys.
- Only the `anthropic-api` and `openai-compatible` providers use an API key. Each reads its key only from its own runtime home's `.env`.

`loadConfiguration` never copies `.env` into `process.env`. The `OPENAI_COMPATIBLE_*` names collide with no variable that the Codex or Claude adapters read.

## Decisions

Interview, all made by the owner on 2026-12-01:

- **D0.** inoai itself drives the endpoint. It does not route through the OpenCode CLI.
- **D1.** Full local agent tools, not chat only, inoai web tools, or MCP tools.
- **D2.** Tiered approvals. Reads inside the project folder run without asking. Every write, edit, or shell command needs an owner Discord card that shows the exact action and expires after 15 minutes. Actions outside the project folder and unsafe previews fail closed.
- **D3.** Task Runs get reads, plus write and edit inside the run's result folder only. Shell commands and other writes are refused, with no cards.
- **D4.** The shell runs plainly, with guards: a fixed working folder, a minimal environment, no stdin, a 120-second timeout, and a 32 KB output cap. No `sandbox-exec`.
- **D5.** One generic provider, `openai-compatible`, built on `fetch`. The NIM base URL is the default. The base URL must be `https:`, or `http:` on loopback.
- **D5a.** Optional `OPENAI_COMPATIBLE_MAX_TOKENS`, default 16384, sent as `max_tokens`.
- **D6.** Six tools: `read_file`, `list_dir`, `search_files`, `write_file`, `edit_file`, and `run_shell`. At most 25 model requests per Turn.
- **D7.** A preview that is too long for the card fails closed. The model is told to make smaller edits.
- **D8.** Memory Review runs as one tool-free request. Usage records tokens only. No compaction. Startup runs `GET /models`. Input is text only.
- **D9.** Protected paths (runtime homes, `.env*`, `.git`) are refused for all file tools after symlinks are resolved. A Turn that ran any tool is never retried automatically.
- **D10.** At most one open approval card per Turn. After a Reject, an expiry, or a failed approval, the remaining write, edit, and shell calls in the same response are refused without cards. A 30-minute wall-clock cap applies per Turn.
- **D11.** Value-shaped secrets in tool results are masked before the model and storage see them. Everything else is stored verbatim. This ADR records the SQLite exception that follows.

Plan review (an independent review returned "sound with fixes"):

- **B1.** In a Task Run, the real path of the run's own result folder is the only exception to the protected-path and working-folder rules. Writes there follow the `writeTaskRunResult` guards.
- **B2.** `TurnOptions` always reaches the runtime, also with no connections. A missing tool policy means read-only, never chat.
- **B3.** The preview rule allows `\n` and `\t` inside the fenced block, refuses only runs of three or more backticks, and uses the value-shaped `secretValue` pattern, not the keyword heuristic.
- **B4.** The approval store functions take the actor and summary as parameters. Startup recovery and live maintenance accept the new summary and card body. The restart notice is neutral for every provider. `startTransport` takes a small approval-handler interface.
- **M1.** Adopted as D11.
- **M2.** The D9 path rules cover the file tools. The shell has a fail-closed mention rule. `.robin-*` and the current runtime home are protected. The shell card says the command is not sandboxed.
- **M3.** Adopted as D10.
- **M4.** Every request starts with exactly one `system` message that holds the current instructions. No mid-conversation system message is sent.
- **M5.** Another 4xx before any output is `pre_start`, not replay-safe, with a fixed request-rejected notice. It does not switch the worker to global FIFO. D5a also came from this finding.
- **M6.** Safe reads open files with `O_NONBLOCK` and accept regular files only. The shell kills its whole process group and settles after a drain deadline.
- **M7.** An approved write re-checks the real path, the link count, and the content hash taken at preview.
- **M8.** A Turn that stops after tool rounds keeps its history up to the last tool result, plus a fixed stub.
- **M9.** Shutdown leaves open cards `pending`. Startup recovery fails them. Approval requests take an `AbortSignal`.
- **Minor 1–12.** The fixed denial note and its order, the Memory Review exclusions, tool calls detected whatever the `finish_reason`, `reasoning_content` kept within a Turn, one replay-safe rule, the working folder from `projectPath`, the config details, `TMPDIR`, the stated Postgres refusal, the `ports.ts` comment, the skills note, and the added tests.

Plan change after the T-0003 review (T-0008, tool layer hardening):

- a regex search runs in a worker thread with a shared 2-second budget, and each line is tested only on its first 4 KB;
- a glob is limited to 256 characters and compiled to a matcher with no backtracking;
- `Bearer` is matched in any letter case, and the JWT pattern is linear;
- masking runs before truncation;
- writes go to a temp file that is renamed over the target, with the M7 checks kept;
- the `list_dir` schema was fixed, and a path that ends with `/` is refused for writes.

## Configuration and startup

Settings are read only from the runtime home's `.env`, and only when `AGENT_PROVIDER=openai-compatible`:

- `OPENAI_COMPATIBLE_BASE_URL`. Blank or missing means `https://integrate.api.nvidia.com/v1`. It must be `https:`, or `http:` with host `127.0.0.1`, `localhost`, or `[::1]`. It must have no credentials, query string, or fragment. The effective value is the URL-parser-normalized form without a trailing `/`. For example, `http://127.1:8000/v1` normalizes to `http://127.0.0.1:8000/v1` and counts as loopback.
- `OPENAI_COMPATIBLE_API_KEY`. Required unless the base URL is loopback. It is never logged, stored, or shown.
- `OPENAI_COMPATIBLE_MODEL`. Required, any non-blank model ID.
- `OPENAI_COMPATIBLE_REASONING_EFFORT`. Optional: `low`, `medium`, or `high`. When set, it is sent as `reasoning_effort`.
- `OPENAI_COMPATIBLE_MAX_TOKENS`. Optional positive integer, default 16384.

On any other home, a non-blank `OPENAI_COMPATIBLE_*` setting prints `Warning: <KEY> is ignored because AGENT_PROVIDER is not openai-compatible`. The warning never shows the value, and validation still passes. `npm run validate` stays offline.

The client reads no `process.env` values. It sets `redirect: "error"`, so the bearer header never follows a redirect. It sends `Authorization: Bearer <key>` only when a key is set.

Before Discord connects, startup sends `GET {base}/models` with a 30-second timeout. No tokens are spent. Startup stops with fixed text that never quotes the key, the URL, or a response body:

- `OpenAI-compatible model check failed: OPENAI_COMPATIBLE_API_KEY was rejected` for a 401 or 403;
- `OpenAI-compatible model check failed: the endpoint does not list OPENAI_COMPATIBLE_MODEL`;
- `OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL` for a network error, a redirect, or any other status.

This provider needs the SQLite history store. On another store, startup fails with `The openai-compatible provider needs the SQLite agent history store`. `postgres/provision.ts` still accepts the value, as for `anthropic-api`.

## Turns

- Every request starts with one `system` message that holds the current instructions (`agent.md`, the Equipped Role, and the skills index). The replayed history and the new user message follow. An instruction change applies to the next request. It costs only prompt-cache reuse.
- Each request sends `stream: true`, `stream_options: { include_usage: true }`, `model`, `messages`, `max_tokens`, `tools` with `tool_choice: "auto"`, and the optional `reasoning_effort`. It sends no `seed`, `temperature`, or vendor-specific field.
- A response with one or more tool calls is a tool round, whatever its `finish_reason`. The tool calls run one at a time, in order. The Turn ends when a response has no tool calls and its `finish_reason` is `stop` or missing.
- `reasoning_content` is kept on the assistant message for the rest of the Turn, because some thinking models need it during a tool loop. It is never shown and never stored.
- **Round cap.** At most 25 model requests per Turn. Tool calls in the 25th response are not run.
- **Wall-clock cap.** At most 30 minutes per Turn, including approval waits and tool runs.
- **Idle timeout.** 300 seconds with no stream data fails the request as `timed_out`. The idle timer is paused while a tool runs or a card waits.
- **SSE limits.** One SSE line, one pending SSE event, and the `/models` body are each limited to 4 MB. A larger one is a protocol error.
- **Concurrency.** The home runs in per-Session mode without a probe. Turns in one Session stay FIFO. After an `uncertain` or `timed_out` Turn, the worker uses global FIFO for the rest of the process.

### Stop notices and stubs

These end a Turn with a fixed notice as its answer:

| Case | Notice | Stub stored after tool rounds |
| --- | --- | --- |
| 25 requests | The turn used too many tool steps and stopped before a final answer. Ask again with a narrower request. | `[Turn stopped: step limit]` |
| 30 minutes | The turn reached its time limit and stopped before a final answer. Ask again with a narrower request. | `[Turn stopped: time limit]` |
| `length` | The reply was too long to finish. Ask for a shorter answer or split the request. | `[Turn stopped: length limit]` |
| `content_filter` | The model declined this request. You can rephrase it and try again. | `[Turn stopped: declined]` |

When one or more tool rounds ran, the notice ends with "Files or commands may already have changed." The Turn then stores its history up to the last tool result, plus the stub (M8). When no tool round ran, nothing is stored, as in ADR 0030. A cancel after tool rounds stores the stub `[Turn cancelled]`.

### Failures

No failure carries a response body, a URL, or the key.

- 401 or 403 → `authentication`: "The OpenAI-compatible endpoint rejected the API key. Check OPENAI_COMPATIBLE_API_KEY in the runtime home's .env, restart inoai, then send a fresh request."
- 429 → `usage`.
- A 400 whose body matches `context length`, `maximum context`, or `too many tokens` → `context_exhausted`: "This thread's OpenAI-compatible API conversation is too long for the model. Use /inoai reset to start a new session. If OPENAI_COMPATIBLE_MAX_TOKENS is larger than the model's context, lower it."
- Any other 4xx before any output, with no tool run → `pre_start`, not replay-safe: "The endpoint rejected the request. Check OPENAI_COMPATIBLE_MODEL and the other OPENAI_COMPATIBLE_* settings."
- A network error or 5xx before any output, with no tool run → `pre_start`, replay-safe.
- An `error` event on a 200 stream before any choice delta is treated as an HTTP error with its numeric code. After a choice delta it is `uncertain`.
- Idle timeout → `timed_out`.
- A stored `agent_history` row that cannot be parsed or fails the replay shape check → `history_unreadable`, not replay-safe (IP-0011). The Turn fails once, with no replay retry: "This thread's saved OpenAI-compatible API conversation could not be read. Use /inoai reset to start a new session." A store read failure, such as SQLite busy, stays `pre_start`, replay-safe.
- Anything after stream output, or after any tool ran → `uncertain`.

A failure is replay-safe only when the stream produced no output and no tool ran in this Turn (D9). This holds for `pre_start` and `timed_out` alike.

**Model variance.** A server or model that rejects `tools`, `tool_choice`, `stream_options`, `reasoning_effort`, or `max_tokens` fails every Turn with the request-rejected notice. Such models are not supported in V1.

## Local tools

| Tool | Arguments | Chat Turn | Task Run |
| --- | --- | --- | --- |
| `read_file` | `path`, optional `offset` and `limit` (lines) | runs | runs, also inside the result folder |
| `list_dir` | optional `path` | runs | runs, also inside the result folder |
| `search_files` | `pattern`, optional `regex`, `path`, `glob` | runs | runs |
| `write_file` | `path`, `content` | owner card | runs inside the result folder only, no card |
| `edit_file` | `path`, `old_string`, `new_string` (exactly one match) | owner card | same as `write_file` |
| `run_shell` | `command` | owner card | refused |

With no tool policy, the runtime uses read-only mode: reads only.

- **Paths.** Relative paths resolve against the working folder (the Session's `projectPath`). Absolute paths are accepted. The real path, after symlinks, must stay inside the working folder. For a new file, the nearest existing parent is checked.
- **Protected paths.** The file tools refuse these, reads included, after symlinks are resolved: any `inoai-connect*`, `.inoai-connect*`, or `.robin-*` folder and everything under it (visible `inoai-connect*` added by RF-0003, 2026-12-12), the current runtime home, any file named `.env` or `.env.*`, and anything under a `.git` folder. Names are compared in any letter case. `list_dir` and `search_files` skip them silently.
- **Task write root.** In a Task Run, the run's result folder (`<runtime home>/results/<task-id>/<run-id>`) is the only exception. Each level below it is checked with lstat, and a symlink is refused. `result.md` there is refused, because inoai writes it.
- **Safe reads.** Files are opened with `O_RDONLY|O_NONBLOCK|O_NOFOLLOW`, and fstat must report a regular file. FIFOs, devices, and sockets are refused or skipped.
- **Safe writes.** The new content goes to a temp file in the same folder. After approval, inoai re-checks that the real path is unchanged, the file is a regular file with one hard link, and its content hash equals the hash taken at preview. Any difference refuses the write with `Refused: the file changed after the preview.` The temp file is then renamed over the target.
- **Caps.** `read_file` returns at most 2,000 lines and 64 KB. `list_dir` returns at most 500 entries. `search_files` returns at most 200 matches and shows at most 500 characters of each line. `run_shell` output is capped at 32 KB. A cut result says so.
- **Size limits.** `read_file` refuses files over 8 MB. `search_files` skips files over 1 MB and binary files (a NUL byte in the first 8 KB). `write_file` and `edit_file` refuse existing files over 1 MB.
- **Errors.** Every tool error goes back to the model as a short fixed `tool` message, such as `Refused: path is outside the project folder.` It never holds a filesystem error message.

### Masking

Before any tool result reaches the model or storage, value-shaped secrets that match `secretValue` are replaced with `[redacted]`:

- `Bearer <token>`, in any letter case;
- `sk-…` and `gh[opurs]_…` keys;
- provider keys: NIM `nvapi-…`, Google `AIza…`, Slack `xox[abprs]-…`, AWS `AKIA…` and `ASIA…` access key IDs, and GitHub `github_pat_…` tokens (IP-0011);
- JWT-shaped tokens;
- `-----BEGIN … PRIVATE KEY-----` blocks, up to the matching END line.

Other key shapes are not masked. The keyword heuristic in `secretLike` (`token =`, `password:`) is not used. It matches ordinary code, and masking those lines would break `edit_file` matches. An `edit_file` whose `old_string` includes `[redacted]` does not match, and the model is told so.

### Shell

- `/bin/sh -c <command>` runs in the working folder in its own process group. stdin is ignored.
- The environment holds only `PATH`, `HOME`, `LANG`, `TMPDIR`, and `TERM=dumb`. Nothing from `.env` and no key.
- After 120 seconds, or on cancel, inoai sends SIGTERM to the process group, then SIGKILL after 5 seconds. The call settles when the shell exits, plus a 2-second drain deadline, so a background child cannot hold it open.
- The model gets the exit status plus merged stdout and stderr, masked and capped at 32 KB.
- **Mention rule.** No card is posted, and the call is refused, when the command text mentions `.env`, `inoai-connect` (with or without a leading dot; widened by RF-0003, 2026-12-12), `.robin-`, `.git/`, or the runtime home's path, in any letter case. This guards against obvious mistakes. It is not a sandbox.

**The shell is not sandboxed.** An approved command runs with the owner's full user permissions. It can read, change, or send anything the owner can, including files outside the project folder and network services. The exact command that the owner approved is the only control. A background process that an approved command starts keeps running after the command returns, even after inoai stops. The shell card says both.

## Approvals

- **Port.** The runtime calls a provider-neutral `ToolApprovals` port: `request(agentSessionId, preview, signal)` returns `approved`, `rejected`, `expired`, `failed`, or `refused`. It never sees Discord.
- **Relay.** `LocalToolApprovalRelay` (`transport/`) posts the card. It checks the owner, the workspace, the conversation, the card message, and an active Session with `agent_provider = 'openai-compatible'` and the matching Agent Session ID. It uses the `inoai:approval:<uuid>:approve|reject` button IDs and a 15-minute expiry. A home has one provider, so it has one approval handler: the Codex relay or this one.
- **Card text.** A shell card shows the exact command and the working folder, plus "Runs with your full user permissions; not sandboxed. Background processes keep running after it returns." A write card shows the path and a full unified diff; for a new file, every line shows as added. An edit card shows the path and the replacement diff.
- **Preview rule.** No card is posted, and the call is refused, when the card text is over 1,900 characters; any field holds `\r` or a control or format character other than `\n` and `\t`; any field holds a default-ignorable code point (such as U+3164), U+2800, an overlay combining mark (U+0334–U+0338, U+20D2–U+20D3, U+20E5–U+20E6), or three or more combining marks in a row (so emoji with U+FE0F, such as ❤️ and keycaps, are refused, because U+FE0F is default-ignorable); the text holds three or more backticks in a row; the text matches `secretValue`; a command matches the URL-credential or `--token`-style flag rules; or the conversation cannot show cards. The model gets `Refused: the change is too large or cannot be shown safely for approval. Make smaller edits.` For a command, the text is `Refused: the command is too large or cannot be shown safely for approval. Use a shorter, simpler command.`
- **Outcomes.** Approved runs the exact previewed action once, under the M7 checks. Rejected, expired, or failed runs nothing, and the model gets a fixed refusal.
- **Records.** The `approvals` row holds the fixed summary `Local tool approval (preview shown only in Discord)`, the outcome, and the actor `runtime:openai-compatible`. The archived card message body is `Local tool approval card`. The command, path, and diff reach SQLite only through `agent_history`.
- **Denial note.** When a chat Turn with any blocked, refused, rejected, or expired tool call still answers, the worker posts one fixed note after the answer: `Some tool actions were not run (refused, rejected, or expired). The answer was written without them.` It never names tools or paths. Ordinary tool failures, such as a missing file or invalid arguments, do not count. Task Runs post no denial note.

### Cancel, shutdown, and restart

- Owner cancel, `/inoai reset`, and Task cancel abort the in-flight request, kill a running shell command's process group, and mark an open card `failed`, with the card edited to a fixed notice. A later click answers "This approval request is no longer available."
- `runtime.close()` and process shutdown leave open cards `pending`. Startup recovery marks them `failed`, records `approval_failed_restart`, and edits each card to the neutral notice: `A saved approval could not be resumed after restart. This card cannot approve anything. Please make a fresh request.` The Codex relay uses the same neutral text.
- During shutdown, the relay closes before the worker stops. An in-flight chat Turn may make one more model request after its approval is refused, before it is cancelled.
- `openDatabase` runs approval recovery. To inspect a live or stopped home's SQLite file without changing it, open the file read-only.

## History and the SQLite secrets exception

History uses the existing append-only `agent_history_sessions` and `agent_history` tables. There is no schema change.

- A `user` row's `content_json` is the user message's content string: the full composed prompt.
- An `assistant` row's `content_json` is a JSON array of every message the Turn produced, in order: assistant messages (with any `tool_calls`, without `reasoning_content`), `tool` result messages, and any stub. Replay expands the array, so no `tool` role is stored.
- The first Turn's system text and tool list are stored once in `agent_history_sessions` for audit. Requests always use the current instructions instead (M4).
- One transaction writes a Turn's rows before its answer is yielded.

**Secrets exception.** AGENTS.md says to keep secrets out of SQLite. For this provider, `agent_history` is an accepted exception (D11):

- Tool arguments are stored verbatim: approved commands, paths, and full write contents. A secret that the model writes into a file or a command is stored.
- Tool results are stored after masking, exactly as the model saw them. Only value-shaped secrets are masked. A secret in another shape, such as `password = hunter2`, is stored.
- inoai's own configuration handling never writes the API key to SQLite. But masking covers only the key shapes listed under Masking. When an approved shell command or a file read prints a key in another shape, that output is stored verbatim in `agent_history` and sent to the endpoint. The mention rule does not prevent this: it is a guard, not a sandbox, and a command such as `cat ../.inoai*/.e*` passes it.

Accepted masking and search deviations:

- A regex is tested only on the first 4 KB of each line, so `$` matches at that cut.
- All files in one search share one 2-second regex budget.
- A glob is limited to 256 characters.
- Search runs on masked text, so it does not find a masked secret value.
- A masked PEM block reads as `[redacted]` followed by blank lines, so line numbers stay correct.
- A JWT directly after `-` is not masked.
- A secret over 16 KB is masked only on its first 16 KB.

## Data flow and billing

Prompts, conversation history, Memory sections, `SKILL.md` text, the contents of every file the model reads, search results, and shell output go to the configured endpoint. The endpoint's owner bills or rate-limits the key's account. NIM bills or rate-limits the NVIDIA account. inoai records input, cached, output, and reasoning tokens for each Turn, summed across its rounds, but no dollar cost.

## Waits

- **Live maintenance.** While a chat Turn, a Task Run, or a Memory Review is processing, or a card is open, a live maintenance command such as `allowlist:add` or `memory add` does not run. It fails with `Maintenance database unavailable: runtime startup recovery is required`, and the owner runs it again after that work ends. This matches the existing rule for processing Turns. Resolved approval rows with either known summary do not block maintenance. This also fixes the latent case for Codex homes that have approval rows.
- **Task Runs.** A due Task waits for an open card to resolve before it runs, because `reserveTaskRun` waits for the worker to be idle.
- **Global FIFO.** After an `uncertain` or `timed_out` Turn, other Sessions wait behind each Turn.

The 30-minute Turn cap bounds these waits. The card itself expires after 15 minutes.

## Side effects before failure

An approved write or command may already have run when a Turn fails, is cancelled, or the process stops. The M8 stub rule keeps history coherent for a stopped or cancelled Turn. A crash or an `uncertain` failure loses that Turn's history, and the Turn is never replayed. The files or commands it changed stay changed.

## Task Runs, skills, and Memory Review

- **Task Runs.** The executor passes `{ mode: "task", writeRoot }`. The prompt line is the CLI line: "Save only requested files inside <output> …". A stop notice becomes the run's `result.md`, and the run counts as completed.
- **Skills.** The worker adds `SKILL.md` text. It skips `prepareSkillScripts` and the execution instructions, as for `anthropic-api`. Skill folders sit inside the protected runtime home, so the file tools cannot open a skill's bundled files. An approved shell command can.
- **Connections.** `connections.json` is ignored with the existing startup warning.
- **Memory Review.** This provider reviews ([ADR 0010](0010-memory-reviews-run-text-only-in-throwaway-sessions.md)). A review is one streamed request with no tools and no history. `reviewInstructions` is the system message. `max_tokens` is the smaller of `OPENAI_COMPATIBLE_MAX_TOKENS` and 16,000. The configured reasoning effort applies. It times out after 600 seconds with no stream event. It fails closed unless the reply is plain text with no tool calls and `finish_reason: "stop"`. Memory Review excludes every new fixed notice, stub, the denial note, the card body, and the neutral restart notice.

## Accepted limits

- An approved write replaces the file. ACLs, extended attributes, and the owner are not kept. The file mode is kept.
- Read-only, setuid, and setgid files cannot be changed through `write_file` or `edit_file`.
- `read_file` refuses files over 8 MB. `write_file` and `edit_file` refuse existing files over 1 MB.
- A background process started by an approved command outlives the command and inoai.
- An intermediate folder may change between the preview and the write (backlog BL-0063).
- No images or attachments, web tools, MCP tools, `apply_patch`, OS sandbox, auto-approve, compaction, cost tracking, skill scripts, Task Run cards, or Postgres support.

## Consequences

- An owner can run an agent on any OpenAI-compatible endpoint, with local file and shell tools under owner approval.
- `agent_history` on these homes can hold secrets that appear in tool arguments or in tool results in a non-masked shape. Protect the runtime home's SQLite file like the project folder.
- Tool quality depends on the model. Models that reject the request fields are not supported.
- Long threads eventually need `/inoai reset`.
