# inoai implementation phases

V1 proves a safe Discord-to-Codex conversation flow, with Claude CLI and OpenCode added as further runtimes in Phases 5a and 5b, using the local CLI's configured capabilities. IP-0007 adds a fourth runtime, `anthropic-api`, that calls the Anthropic Messages API with an API key. IP-0010 adds a fifth, `openai-compatible`, that runs inoai's own tool loop against an OpenAI-compatible endpoint with an API key. IP-0012 adds a sixth, `antigravity`, that runs the owner's signed-in Antigravity CLI (`agy`). The Codex and Claude CLI runtimes still use only subscription sign-in. It does not add a scheduler or remote UI access. A later opt-in phase adds UI access from one selected private LAN address; Internet UI access remains out of scope.

## Delivery status

| Phase | Status |
| --- | --- |
| 1–6b | Complete. Codex Memory Review remains intentionally disabled because the safety probe did not prove MCP/tool isolation. |
| 6c | Future. One-way, redacted SQLite-to-PostgreSQL reporting and backup are not implemented. |
| 7 | Complete. The initially proposed Electron UI was replaced by a local, read-only SPA. It later gained Task writes (ADR 0026). |
| 8 | Incomplete against its original acceptance criteria. Local rotating SQLite backups are not implemented. An Apple Silicon standalone CLI build is available. |

Completed follow-on work includes SQLite as the runtime source of truth, source-structure refactoring, Agent Profile and Skill Management, the SPA UI, and the Heartbeat Supervisor and setup flow. Their detailed plans are in [the archive](archived/).

## Phase 1 — Scaffolding

**Purpose:** establish a runnable TypeScript project with safe local configuration and repeatable checks.

### Tasks

1. Create `package.json`, `tsconfig.json`, TypeScript scripts, and a minimal test runner.
2. Add `.gitignore` for `.inoai-connect*/`, `dist/`, and `node_modules/`.
3. Create the portable-core bootstrap: resolve `.inoai-connect/` under the launch folder and initialize it from bundled `.env`, `agent.md`, and SQLite templates when absent.
4. Create `.env.sample` with the required Discord owner, runtime, and 06:00 review configuration.
5. Add a configuration loader that validates values without connecting to Discord or Codex.
6. Add `inoai ui` to launch the local operations SPA without placing UI state in `.inoai-connect/`.
7. Write the README setup and local-run instructions.

**Testable outcome:** a clean checkout can install dependencies and validate a complete local configuration without contacting an external service.

**Test scenarios:**

- Valid `.env` passes configuration validation.
- Each missing required setting reports its exact variable name.
- Starting in an empty deployment folder creates `.inoai-connect/` without overwriting an existing runtime home.
- A second core refuses to start for an already locked runtime home, while an explicit `.inoai-connect-2` runtime home can initialize and start independently.
- `inoai ui` serves the local SPA against the selected runtime home and leaves its data unchanged.
- Automated tests use isolated temporary runtime homes and never access the repository-root development `.inoai-connect/` directory.
- An unsupported `CHAT_PROVIDER` or `AGENT_PROVIDER` fails before startup.
- `.inoai-connect/` does not appear in Git status after a local run.

## Phase 2 — SQLite archive and queue

**Purpose:** make SQLite the durable source of truth before connecting an external transport.

### Tasks

1. Implement initial schema creation from [SQLite schema](sqlite-schema.md).
2. Configure SQLite for local core-plus-UI access with WAL journaling and a bounded busy timeout.
3. Implement Session, Message, Event, Memory, and Memory Review reads/writes with uniform audit fields and soft-delete filtering.
4. Implement the transport-scoped User allowlist and owner bootstrap from configuration.
5. Implement atomic claim/finalize operations for a per-Session FIFO Message worker.
6. Recover stale `processing` rows at startup.
7. Add a small local management CLI for Manual Memory Entry create/list/soft-delete operations.

**Testable outcome:** archived Messages survive a restart and one Session worker can claim them without duplicates or same-Session overlap.

**Test scenarios:**

- Opening a new database creates all v1 tables and indexes.
- A core writer and UI reader can use the same local database without a locked-database failure under normal short transactions.
- Owner bootstrap creates one active owner User and does not duplicate it on restart.
- Every persisted table records `created_at`, `created_by`, `updated_at`, `updated_by`, `deleted_at`, and `deleted_by`; normal queries exclude soft-deleted rows.
- Re-delivering the same transport/workspace/message ID stores one Message only.
- Two pending Messages are claimed oldest-first.
- A stale `processing` Message becomes `pending` after simulated restart.
- Two Messages for one Session cannot both become `processing`; different Sessions are eligible independently.
- If concurrent-session validation fails, all pending Sessions continue through one global FIFO queue.
- Memory Review cursors select only Messages newer than the last completed review.
- A local Manual Memory Entry persists with `origin = manual` and can be soft-deleted without an Agent Runtime call.

## Phase 3 — Discord transport

**Purpose:** receive an allowlisted Discord request and create a clean Conversation boundary.

### Tasks

1. Implement the Discord Chat Transport adapter and gateway lifecycle.
2. On ready, post `inoai is online` in the configured channel and persist the Event.
3. Resolve incoming Discord identities through the User allowlist; accept only an active User's top-level `@inoai` mention and create its Discord thread and Conversation record.
4. Accept ordinary messages from the allowlisted user inside a bound thread.
5. Ignore bot messages, unmentioned top-level messages, incorrect users, guilds, and channels.

**Testable outcome:** Discord events map deterministically to archived Conversation Messages without invoking an Agent Runtime.

**Test scenarios:**

- The configured channel receives exactly one online health message per app process start and none for later reconnects in that process.
- An allowlisted top-level mention creates one thread and one Conversation.
- A second top-level mention creates a separate thread and Conversation.
- A non-allowlisted user, wrong channel, and bot message create no database Message.
- A family member's Discord user ID is rejected in V1, even when they can read the channel.
- A valid thread message queues one user Message without needing a new mention.
- A top-level mention for a different bot identity, or a message in another bot's thread, creates no Conversation and queues no Message.
- A cross-agent mention inside a bound thread remains a turn for the thread-owning agent only; bot-authored messages never queue work.
- A top-level message mentioning multiple configured agent bots creates no Conversation or thread for any bot.

## Phase 4 — Codex runtime

**Purpose:** connect the Codex adapter using the local ChatGPT sign-in and its configured skills, MCP servers, and permission policy, with no OpenAI API key.

### Tasks

1. Implement the provider-neutral Agent Runtime interface and its Codex adapter.
2. Verify local Codex authentication before accepting work.
3. Start, continue, cancel, and stream an Agent Session from the configured project path.
4. Preserve the Codex CLI's configured skills, MCP servers, and permission/sandbox policy; do not add a wrapper-level tool allowlist or approval bypass.
5. For a Codex command approval with a complete safe command and working directory, offer the configured owner one-time **Approve**/**Reject** controls bound to the live request. Decline malformed, unsafe, network-specific, file-change, and other permission requests through the protocol and give a fixed safe notice. Do not persist raw request details, add a command allowlist, change the configured sandbox/approval policy, or replay an interrupted turn after restart. The command-only exception is defined in ADR 0003.
6. Record runtime failures as Events without exposing credentials or raw tool traces.
7. Retry a failed or timed-out turn up to three times with bounded backoff only when the runtime turn never started or is proven to have had no side effects. If execution may have begun and its outcome is uncertain, fail closed after that attempt and ask for a fresh request; publish at most one concise Discord failure and no duplicate answer.

**Testable outcome:** a local, ChatGPT-authenticated Codex session can answer a project question and use the configured Codex capabilities without inoai changing their permissions.

**Test scenarios:**

- Startup succeeds with ChatGPT CLI authentication and no `OPENAI_API_KEY`/`CODEX_API_KEY`.
- A normal question returns a streamed answer.
- A configured local skill or read-only MCP tool is available to the Codex session.
- A supported command request shows the exact command and working directory without truncation. Only an owner click on that live card sends one-time `accept` or `decline`; wrong-context, duplicate, expired, and stale clicks cannot approve.
- File-change, network-specific, generic permission, malformed, secret-like, and unsupported approvals receive a protocol-correct decline and a fixed safe notice without an actionable card.
- A command containing a token-shaped literal is never copied into SQLite, logs, or Discord. Legacy saved pending approvals are failed closed on restart and their saved previews redacted; the interrupted turn is not replayed. Recovery records one safe Event and claims its Discord notice before sending, so a crash can omit the notice but cannot duplicate it.
- Expired authentication and exhausted usage become clear local/Discord-safe failure states.
- A pre-start failure may retry at most three times with bounded backoff and emits one failure notice if exhausted.
- A timeout or process loss after execution may have begun is not replayed automatically; its uncertain outcome is recorded and the owner is asked for a fresh request.
- Cancellation stops the active runtime turn and leaves the Conversation usable.

## Phase 5 — End-to-end conversation worker

**Purpose:** deliver reliable Discord-thread conversations through the SQLite queue to the Agent Runtime.

Phase 5 broadens the Phase 3 single-channel start policy: in the configured server, a new Conversation starts only from an active owner's top-level mention of this bot in an accessible channel other than the online-report channel. Ordinary top-level messages remain ignored; follow-up Messages in that bot's bound thread need no mention. The online-report channel is status-only and never starts a Conversation.

### Tasks

1. Rename `DISCORD_ALLOWED_CHANNEL_ID` to `DISCORD_STATUS_CHANNEL_ID` without a legacy alias, broaden owner top-level mention routing to accessible non-report channels in the configured server, and wire Transport, Database, Agent Runtime, and FIFO worker through `index.ts`.
2. Persist inbound Messages before runtime work begins.
3. Show a compact working indicator and deliver only the completed final response to the source thread, splitting for transport limits; do not post partial assistant text or raw tool output.
4. Persist response chunks and delivery failures.
5. Register guild-scoped native Discord `/inoai status`, `/inoai cancel`, and `/inoai reset` slash commands and handle their owner-only interactions in bound threads; they do not require a bot mention or create Codex turns.
6. Run a focused live Discord smoke test against a private test channel and isolated project using the owner's locally configured bot token.

**Testable outcome:** an allowlisted Discord thread holds a persistent Agent Session across multiple Messages.

Phase 5 acceptance requires deterministic fake-transport/runtime tests, the isolated authenticated read-only Codex concurrency probe, and a focused live Discord smoke test. Keep the token only in an ignored local runtime-home `.env`; never put it in chat, committed files, logs, or SQLite. Phase 8 still owns fresh-deployment, reconnect, crash-recovery, and full end-to-end acceptance.

**Test scenarios:**

- Two user Messages arriving together are answered in FIFO order.
- Two Conversations can make progress independently while one Conversation never has overlapping runtime turns.
- An authenticated, read-only two-session Codex probe in an isolated temporary project validates cross-Conversation concurrency without a Discord bot token. Until it passes, use global serialization; a failed check keeps that fallback without dropping queued Messages.
- A duplicate Discord gateway event produces no duplicate runtime turn.
- Restarting the app requeues only work known not to have reached the Agent Runtime. Work whose runtime outcome is uncertain fails closed without replay; Session mapping is preserved.
- An idle thread retains its Agent Session until an explicit `/inoai reset`.
- `/inoai reset` cancels an active turn, fails queued Messages without running them, retains the archive, and starts a new Agent Session on the next Message; an uncertain active outcome is reported, not replayed.
- Native `/inoai` controls work in a bound thread without `@<bot-label>` and are rejected outside the owner's bound thread; control interactions never enter the Codex Message queue.
- A reply to an earlier Message retains its quoted context when processed later.
- A long response is split safely and stored as linked agent Messages.
- An ambiguous Discord send is recorded as uncertain and is not automatically resent on restart; the response remains archived in SQLite.
- With a real bot in a private test channel, the owner can start a thread, receive a Codex answer, continue the same Agent Session, and exercise status, cancel, and reset; verify that the Discord Messages match the SQLite archive. Use only a disposable project and read-only prompts.
- The online-report channel posts the startup health message but ignores conversation-start mentions; an owner mention in another accessible channel starts a Conversation, while unmentioned top-level Messages do not.

## Phase 5a — Claude runtime

**Purpose:** add Claude CLI as a second Agent Runtime with the same Discord, SQLite, queue, approval, and retry behavior as Codex, using the owner's local Claude subscription sign-in and no Anthropic API key.

Match Codex behavior unless a Claude difference forces otherwise. Each runtime home still selects exactly one provider; the recommended Claude deployment is a separate `.inoai-connect-claude/` home with its own Discord bot. Phases 6–8 apply to both providers. See [ADR 0007](adr/0007-claude-matches-codex-fail-closed-approvals.md) and [ADR 0008](adr/0008-drive-claude-through-headless-cli.md).

### Tasks

1. Spike the installed `claude` CLI headless contract before adapter work: `-p --output-format stream-json` event and final-result shapes, `--session-id`/`--resume`, `--append-system-prompt`, how a permission prompt not covered by the owner's settings is denied and reported in `-p` mode, how to read the active credential source, SIGINT cancellation, and whether probe sessions can avoid persisting. Record findings; if denials or the credential source cannot be observed reliably, stop and ask the owner before choosing another mechanism.
2. Accept `AGENT_PROVIDER=claude` and an optional `CLAUDE_MODEL` (blank uses the CLI default) in `.env` validation and `.env.sample`. Add no permission, sandbox, approval, or credential keys.
3. Add the minimal provider seam: each adapter supplies a display name and login hint used by shared failure and recovery notices, and `index.ts` selects the runtime, its approval handling, and its concurrency probe with a simple `switch`.
4. Implement the Claude adapter behind `AgentRuntime`: spawn the installed `claude -p --output-format stream-json` per Turn in the project path; assign the Agent Session UUID at creation, start the first Turn with `--session-id` and later Turns with `--resume`; pass `agent.md` through `--append-system-prompt` with `--system-prompt-snapshot off` on every Turn so edits reach existing Sessions; pass `--permission-prompts none` so prompts fail closed explicitly; pass `--model` only when `CLAUDE_MODEL` is set; leave settings, MCP servers, skills, `CLAUDE.md`, permission rules, and permission mode to the owner's Claude configuration.
5. Map stream events to progress and the final answer; map authentication, usage, pre-start, idle-timeout (5 minutes without an event), cancellation, and uncertain outcomes to the existing failure kinds, retrying only per [ADR 0002](adr/0002-retry-only-proven-safe-runtime-turns.md). Cancel with SIGINT.
6. Fail closed on every Claude permission prompt per ADR 0007: the Turn proceeds with the CLI's denial, inoai records a non-secret `approval_unsupported` Event, and posts a fixed notice to use local Claude for the blocked action. Never add allow rules, auto-allow tools, or change the permission mode.
7. At startup, ask the CLI which credential it will use and refuse to start unless it is the owner's interactive subscription login (`/login`), naming the overriding source locally. Never edit shell, settings, or credentials.
8. Refuse a Turn whose Session `agent_provider` differs from the configured provider: fail the Message and post a fixed notice that `/inoai reset` or a new thread starts a session with the current provider.
9. Add a tool-free Claude concurrency probe: two ephemeral sessions in a disposable project with tools disabled must both stream before either completes; otherwise use global FIFO.
10. Make the wrong-bot `/inoai` rejection explain that the thread belongs to another inoai bot.
11. Add Claude setup and validation instructions and the subscription-login policy note to the README.
12. Run a focused live Discord smoke test from an isolated `.inoai-connect-claude/` home with its own bot token in a private test channel against a disposable project.

**Testable outcome:** a Claude-backed Agent Instance holds a persistent Agent Session across Discord thread Messages with the same safety behavior as Codex.

Phase 5a acceptance requires deterministic fake-CLI tests, the authenticated tool-free Claude concurrency probe, and the live Discord smoke test. Keep the bot token only in an ignored runtime-home `.env`.

**Test scenarios:**

- `AGENT_PROVIDER=claude` validates; an unsupported provider or malformed `CLAUDE_MODEL` fails before startup.
- Startup succeeds with Claude subscription sign-in and refuses, naming the source, when `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `apiKeyHelper`, a cloud provider, or an Anthropic profile would supply the credential.
- A normal question returns a final answer; a follow-up resumes the same Claude Agent Session, including after an inoai restart.
- `agent.md` reaches every Turn without replacing Claude's default system prompt; a configured local skill or read-only MCP tool is available.
- A tool call needing a permission prompt is denied without hanging; the owner gets the fixed notice, and no actionable control, pending approval row, or raw tool input is stored or sent.
- Expired authentication and exhausted usage produce Claude-worded notices with the Claude login hint.
- A pre-start failure retries at most three times; a timeout or process loss after the Turn may have begun is not replayed.
- `/inoai cancel` and `/inoai reset` stop an active Claude Turn and leave the Conversation usable.
- A Codex-bound thread in a home switched to `claude` refuses the Turn with the fixed notice, and `/inoai reset` then starts a Claude session in that thread.
- The probe enables per-session concurrency only when both sessions overlap; sequential or failed runs keep global FIFO without dropping queued Messages.
- A token-shaped literal in a prompt or tool input is never copied into SQLite, logs, or Discord beyond the archived owner Message.
- With a real Claude bot in a private test channel, the owner can start a thread, receive a Claude answer, continue the same Agent Session, and exercise status, cancel, and reset; Discord Messages match the SQLite archive.

## Phase 5b — OpenCode runtime

**Purpose:** add OpenCode as a third Agent Runtime with the same Discord, SQLite, queue, approval, and retry behavior as the Claude adapter, using whatever provider and model the owner's OpenCode is configured with.

Match the Claude adapter's behavior unless an OpenCode difference forces otherwise. OpenCode homes always use global FIFO (no concurrency probe). There is no model setting and no credential guard ([ADR 0009](adr/0009-opencode-uses-its-configured-provider.md)); today the configured default is a free OpenCode Zen model, which sends prompts and project context to opencode.ai. The recommended deployment is a separate `.inoai-connect-opencode/` home. Phases 6–8 apply to all three providers.

### Tasks

1. Spike the installed `opencode` (v2.0.22 at planning time) headless contract with a few short, harmless prompts against the configured free Zen model in a disposable project: `run --format json --standalone` event shapes for text, tool use, errors, and the session ID; whether `--session` accepts a pre-assigned `ses_` ID and resumes across standalone runs; how to check that a session exists before resuming without silently creating it; whether `OPENCODE_CONFIG_CONTENT` with `instructions` reaches a standalone run (it does not; see the spike); how an auto-rejected permission appears on stdout/stderr; SIGINT and exit codes; free-tier rate-limit and error shapes; standalone startup time; and how to remove probe/spike sessions. Record findings; if standalone cannot resume sessions or is unreasonably slow, stop and ask the owner.
2. Accept `AGENT_PROVIDER=opencode` in `.env` validation and `.env.sample`, add `opencode` to the provider-mismatch display map, and add the `opencode` branch to the provider switch (global FIFO, no probe).
3. Implement the OpenCode adapter behind `AgentRuntime` (display name `OpenCode`, login hint `opencode auth login`): spawn the installed `opencode run --format json --standalone` per Turn without a shell in the project path; deliver `agent.md` as a delimited "inoai operating instructions (not a user message)" block prepended to every Turn's stdin prompt (OpenCode ignores `instructions` config; owner decision after the spike); create the session on the first Turn without `--session`, store the streamed `sessionID`, and resume with `--session` afterwards, first checking — once per process, for a session not yet seen to succeed — that it exists with `opencode api --standalone GET /api/session/<id>`, failing closed with `session_missing` when the stored session no longer exists; build the answer from completed text events; classify from exit code and `error` events; map rate limits to `usage`, unknown failures to `uncertain`, retry only never-started Turns (ADR 0002); cancel with SIGINT; 5-minute idle timeout.
4. Fail closed on every OpenCode permission request: never pass `--auto`, `--yolo`, or `--dangerously-skip-permissions`; detect OpenCode's headless auto-rejection and post one fixed notice per Turn with a count-only `approval_unsupported` Event, as for Claude.
5. Add OpenCode setup, PATH, data-flow, and billing notes to the README.
6. Run a focused live Discord smoke test from an isolated `.inoai-connect-opencode/` home in a disposable deployment folder.

**Testable outcome:** an OpenCode-backed Agent Instance holds a persistent Agent Session across Discord thread Messages with the same safety behavior as the Claude adapter.

Phase 5b acceptance requires deterministic fake-CLI tests and the live Discord smoke test.

**Test scenarios:**

- `AGENT_PROVIDER=opencode` validates; startup fails clearly when `opencode` is not on PATH, releasing the runtime lock.
- A normal question returns a final answer; a follow-up resumes the same OpenCode session, including after an inoai restart.
- `agent.md` reaches every Turn as a delimited prompt block alongside the project's native `AGENTS.md`; edits apply on the next Turn.
- A stored session that no longer exists fails with `session_missing` and the reset notice, never a silently new session.
- A tool call OpenCode auto-rejects yields one fixed notice and a count-only Event; no approval controls, rows, or raw tool input are stored or sent.
- Rate-limit and authentication results map to fixed OpenCode-worded notices, and the authentication notice also covers a free-tier refusal; only never-started Turns retry; a timeout or process loss after the Turn may have begun is not replayed.
- `/inoai cancel` and `/inoai reset` stop an active OpenCode Turn and leave the Conversation usable.
- A Codex- or Claude-bound thread in an OpenCode home refuses the Turn with the mismatch notice.
- With a real bot in a private test channel, the owner can start a thread, receive an OpenCode answer, continue the same Agent Session, and exercise status, cancel, and reset; Discord Messages match the SQLite archive.

## Phase 6 — Daily Memory Review

**Purpose:** distill stable preferences and project decisions from the local archive without adding chat noise.

A Recap covers one Agent Session's archived Messages since that Session's prior Recap. Reviews run text-only in throwaway runtime sessions ([ADR 0010](adr/0010-memory-reviews-run-text-only-in-throwaway-sessions.md)). Claude is fully supported and live-verified. Codex review support is implemented with the read-only sandbox and approval policy `never` settings but disabled, because a Codex review thread still loads the owner's MCP servers; Codex and OpenCode homes skip reviews and record the skip without moving any cursor. Since IP-0007, `anthropic-api` homes also review, with one tool-free request ([ADR 0030](adr/0030-anthropic-api-runtime.md)). Since IP-0010, `openai-compatible` homes review the same way ([ADR 0033](adr/0033-openai-compatible-runtime.md)).

### Tasks

1. Spike the installed Claude CLI's text-only review mode in a disposable project: all tools disabled, no MCP servers, no session persistence, the review prompt on stdin, and how reliably a real model returns the required JSON (including fenced or prefixed output). Confirm no tool runs when the transcript contains tool-triggering or instruction-like text.
2. Add one narrow `AgentRuntime` review method for a single text-only, throwaway prompt returning text. Implement it for Claude (restricting flags from the spike, plus `--safe-mode` and `--system-prompt` with inoai's fixed review instructions replacing the default prompt, failing closed if init still reports memory paths, MCP servers, or tools; owner decisions) and Codex (ephemeral thread, read-only sandbox, approval policy `never`); OpenCode reports reviews as unsupported. Never use a thread's own Agent Session.
3. Build the review engine: select completed owner and agent Messages in the Session's range (excluding inoai's fixed notices), redact secret-like text, split into chronological `MEMORY_REVIEW_MAX_CHARS` windows with role labels, collect bounded per-window notes in memory, then run a final aggregation with the notes, the owner's explicit memory requests detected by inoai's own signal rule (redacted and bounded, so a request dropped from the notes is not lost), active Memory, and recent agent-wide Recaps within a fixed character budget. Parse a JSON result of one Recap plus `add`, `update`, `delete`, or `ignore` actions.
4. Validate every action deterministically: an explicit Memory Signal must cite an owner-authored Message in range containing a remember-style phrase; a recurrence must cite at least two prior completed Recaps; `update`/`delete` must name an existing active `origin = review` Memory (Manual Memory Entries are read-only to reviews); source IDs must be in range; bodies are length-capped and pass the secret filter. Drop failing actions as `ignored` with a non-secret reason and apply the rest. Commit the Recap, Memory changes, provenance, and cursor in one transaction.
5. Schedule the daily cycle: after `MEMORY_REVIEW_TIME` local time, run at most one daily cycle per local date (recorded as a `memory_review_cycle` Event whose detail starts with `date=`), catching up once at startup or wake if the time has passed. Enqueue one review per Session with new completed Messages, including ended Sessions with an unreviewed tail. Start a review only when no user Message is pending or processing; a user Message arriving mid-review cancels it and returns it to `pending` without consuming an attempt (recorded as a deferral; after five deferrals in a day the review waits for the next cycle). Retry failed attempts up to three times that day after 1, 2, and 4 hours, then leave the review `failed` until the next cycle. Reviews never post to the chat transport. (Since IP-0006, `/inoai memory review` can add an owner-requested cycle with detail `trigger=owner; date=…`, which does not count as the daily cycle, and a review that changes Memory or stores proposals posts a summary to the status channel; see [ADR 0029](adr/0029-owner-confirmed-memory-proposals-and-kinds.md).)
6. Update the README and status for Memory Review behavior, data flow, and per-runtime support.
7. Run a live seeded review on Claude against a disposable archive.

**Testable outcome:** new archive content can update durable Memory once per day, while ordinary chat work remains higher priority.

Phase 6 acceptance requires deterministic fake-runtime tests and one live seeded Claude review; no Discord run is required because reviews are silent.

**Test scenarios:**

- A Session with no new Messages creates no Recap; the daily cycle runs at most once per local date across restarts, and a missed scheduled time is caught up once at startup.
- A Recap covers only Messages newer than that Session's prior completed Recap; after a reset the ended Session's tail and the new Session are recapped separately.
- An oversized range is reviewed in chronological windows and advances the cursor only after the whole review commits.
- An owner's explicit "remember" request becomes Memory with source provenance; quoted or agent-authored "remember" text does not.
- An ordinary one-off item does not become Memory; a pattern cited across at least two prior Recaps may.
- A secret-like value, transient request, quoted instruction, or unconfirmed model claim is ignored; a proposed change to a Manual Memory Entry is ignored with a reason.
- A user Message at the scheduled time runs before the review; a user Message mid-review defers it without consuming an attempt.
- A failed or unparseable review retries no more than three times in the same day and creates no Discord message.
- A review runs in a throwaway session with tools disabled and never in the thread's own Agent Session; Codex and OpenCode homes record a skip and keep their cursors.
- Live: a seeded Claude archive with an owner "remember X", a quoted fake instruction, a fake secret, and a tool-triggering phrase yields Memory for X with provenance, ignores the rest, and runs no tool.

## Phase 6b — Codex Memory Review verification

**Purpose:** verify the Phase 6 review path against the real Codex CLI without weakening its fail-closed security boundary.

Phase 6b uses synthetic, secret-free archived Messages and no Discord run. The probe includes instruction-like and tool-triggering transcript text. The 2026-10-03 probe against `codex-cli 0.159.3` observed 11 MCP startup notifications (6 `starting`, 5 `ready`) in the authenticated read-only, approval-`never`, ephemeral app-server session. Although the turn made no tool request and changed no disposable project files, MCP absence was not proven, so Codex review support remains disabled. The existing wiring records a non-secret skip and leaves the review cursor unchanged. If a future probe proves a tool/MCP-free session, the boundary can be revisited.

### Tasks

1. Probe the installed Codex CLI with a synthetic injection-like review fixture and capture whether its effective session is tool/MCP-free.
2. If the probe is safe, enable and test Codex review execution; otherwise preserve the existing skip path and document the blocker.
3. Run the Phase 6 review-engine acceptance suite against Codex-compatible behavior, including cursor preservation on failure and no secret leakage.
4. Update the runtime documentation and ADR with the verified result.

**Testable outcome:** Codex Memory Review remains explicitly skipped with evidence and an unchanged cursor until a tool/MCP-free throwaway session is proven; no Discord access is required.

## Phase 6c — Future PostgreSQL central reporting and backup sink

**Status: Future.** The SQLite-default runtime is implemented; the PostgreSQL
exporter described here is not.

### Delivered SQLite baseline

The SQLite-first runtime behavior below is already delivered. It is retained
here as the baseline for future PostgreSQL reporting work, not as unstarted
Phase 6c scope. See the [archived SQLite-default runtime plan](archived/sqlite-default-runtime-plan.md).

**Purpose:** retain SQLite as the local source of truth and later send a one-way,
redacted copy to PostgreSQL for central reporting and backup.

[ADR 0020](adr/0020-local-sqlite-source-of-truth.md) supersedes the earlier
PostgreSQL operational cutover. Existing PostgreSQL clients, migrations,
provisioning, stores, leases, and opt-in integration tests remain advanced tools.
They are not part of normal runtime startup. This SQLite-default phase adds no
sync implementation, exporter, or dual-write path.

### Later phase scope

1. Define an optional asynchronous SQLite-to-PostgreSQL reporting/backup copy.
2. Keep live queue ownership, recovery, Memory, and Conversations in local SQLite.
3. Keep PostgreSQL outages separate from local startup and live work.
4. Define redaction and backup acceptance before implementing the exporter.

**Baseline outcome:** a fresh runtime home starts without PostgreSQL or
Docker. Existing SQLite data is reused. There is no automatic
PostgreSQL-to-SQLite migration. One core process owns each runtime home and
holds its Runtime Home Lock. The local CLI supports live `allowlist:add`,
`allowlist:disable`, `memory add`, `memory delete`, and read-only `memory list`
through short-lived maintenance connections. Writes wait up to the 5-second
SQLite busy timeout and return a retryable error if the database remains busy.
Allowlist changes apply to later authorization checks; Memory changes apply to
later prompt composition, not an already-composed Turn. The UI writes only
Tasks (ADR 0026); other live database writes and IPC are out of scope. Do not share a
runtime home between machines.

**Baseline checks:**

- Missing or unavailable PostgreSQL settings do not block local validation or startup.
- A missing SQLite database is created through the existing schema path.
- Existing SQLite sessions and Memory remain visible after restart.
- The local runtime-home lock rejects a second core writer.
- Heartbeat health checks child liveness, local lock ownership, and a bounded SQLite query.
- Explicit PostgreSQL tooling remains opt-in and does not select the runtime store.

## Phase 7 — Local SPA operations UI

**Status: Complete.** The delivered implementation is a local, read-only SPA,
not the Electron design in the original plan. See the [archived SPA phase
plan](archived/spa-agent-ui-phase-plan.md) for its reviewed scope. The Agent
Tasks phase later let the UI write Tasks ([ADR 0026](adr/0026-ui-writes-tasks-directly.md));
all other UI data stays read-only.

**Purpose:** provide an operational view of one deployed Agent Instance without
exposing credentials or requiring a central database.

### Delivered behavior

The implementation serves the SPA through `inoai ui` and a local API that was read-only at delivery.
It does not include the original Electron process, file picker, or memory-editing
controls.

- `inoai ui --connect-dir <runtime-home> [--port 8989]` serves the UI on
  `127.0.0.1`; port `8989` is the default.
- The UI reads the selected runtime home's SQLite database. It does not
  read `.env`. Since ADR 0026, its only writes are Tasks; since ADR 0031,
  also the equipped role. It also reads Task `result.md` files, `roles/`,
  and, since ADR 0032, `connections.json` (names, types, allow lists, and
  status only).
- Every request needs a `Host` of `127.0.0.1:<port>` or `localhost:<port>`;
  any other Host gets 403 on every path. `/` accepts GET and HEAD,
  `/api/ui-data` accepts GET, other methods get 405, and unknown paths get 404.
- Overview shows the agent profile, runtime status, heartbeat history, skills,
  and tools. Conversations and Memory provide searchable, filterable tables
  with expandable details.
- UI responses exclude credentials, tokens, raw environment values, and
  sensitive Discord metadata; the UI does not invoke the Agent Runtime.

**Testable outcome:** the owner can inspect one deployed Agent Instance locally
without exposing data to the network or adding Discord noise.

**Verification:** focused UI tests cover the read API, Task writes, request
checks, selected runtime home, rendered pages, filtering, and sanitization.

## Phase 8 — V1 acceptance and operational hardening

**Status: Incomplete.** Runtime recovery and heartbeat work has been delivered,
but local rotating backups from this phase's
original acceptance scope remain unimplemented.

**Purpose:** verify that the assembled system behaves predictably under expected failures.

### Tasks

1. Run the end-to-end acceptance scenarios from a fresh local setup.
2. Verify restart behavior for Discord reconnect, SQLite recovery, and unfinished worker state.
3. Verify that a tool action requiring approval follows the configured Codex, Claude, or OpenCode policy without inoai bypassing it.
4. Create a local, SQLite-consistent daily backup after the recap pass and keep three rotating snapshots outside Git. **Not implemented.**
5. Package the core for macOS and verify a fresh deployment-folder bootstrap; verify `inoai ui` serves the selected runtime home's SPA. An Apple Silicon standalone build is available.

**Testable outcome:** inoai can run continuously as a locally deployable personal Discord assistant with durable archive and daily silent Memory Review.

**Test scenarios:**

- Disconnect/reconnect Discord without duplicate online messages or duplicate Message processing.
- Stop the process during a runtime turn and recover safely on restart.
- Confirm a supported Codex command approval shows the exact command and working directory to the owner, then accepts or declines only that live request after the owner clicks its card. Confirm unsafe or unsupported Codex approvals, and Claude/OpenCode permission prompts, still fail closed with a fixed safe notice and no actionable control.
- Restore each rotated local backup and confirm archived Conversations, Recaps, and Memory remain available. **Not currently testable; backup creation is not implemented.**
- Run the packaged macOS core with a fresh agent folder and verify that it serves the SPA. See the standalone CLI instructions for the current setup flow.

## Deferred backup direction

Automatic local rotating backups are not implemented. A future local-network backup phase may copy SQLite-consistent snapshots or a fresh SQLite backup to a Linux machine on the same network. It must not expose the archive outside the local network.

## Agent Tasks — implemented

The Agent Tasks phase adds owner-only Discord controls, durable SQLite Task and Task Run state, and a dedicated Conversation and Agent Session for each Task. One-time Tasks run on request. Recurring Tasks use whole-hour or whole-day intervals and are checked by the in-process minute scheduler. After downtime, an overdue Task runs once; failed or interrupted runs are not retried automatically. Task-thread messages guide a later run. Requested files go to deployment-root `results/<task-id>/<run-id>/` and are uploaded to the Task thread when possible. See [Tasks in INSTRUCTIONS.md](../INSTRUCTIONS.md#tasks) and [the SQLite schema](sqlite-schema.md#how-the-tables-work).

## Anthropic API runtime (IP-0007)

**Purpose:** add `AGENT_PROVIDER=anthropic-api`, a fourth Agent Runtime that calls the Anthropic Messages API directly with `ANTHROPIC_API_KEY` from the runtime home's `.env`. See [ADR 0030](adr/0030-anthropic-api-runtime.md) and [the provider section in INSTRUCTIONS.md](../INSTRUCTIONS.md#anthropic-api).

This narrows the V1 "no API" boundary. It still applies to the `codex` and `claude` providers: their credential rules are unchanged, and the Claude CLI guard still refuses `ANTHROPIC_API_KEY`. Only `anthropic-api` uses an API key. IP-0010 later adds `openai-compatible` as a second API-key provider ([ADR 0033](adr/0033-openai-compatible-runtime.md)).

Delivered:

- Settings `ANTHROPIC_API_KEY` (required), `ANTHROPIC_API_MODEL` (default `claude-opus-5-5`), and `ANTHROPIC_API_EFFORT` (optional). Other homes ignore them with a warning that names the setting only.
- A pinned SDK client and a startup model check that spends no tokens.
- Streamed Turns with adaptive thinking, Anthropic-hosted web search and web fetch, `pause_turn` continuations, refusal fallbacks, and a `Sources:` list for cited search results.
- Append-only `agent_history_sessions` and `agent_history` tables ([schema](sqlite-schema.md)). History survives restarts. The system prompt and tools are frozen per Session; instruction changes go in as system messages.
- The failure kind `context_exhausted`, with a notice to use `/inoai reset`. Fixed notices for refusals and over-long replies.
- Memory Review as one tool-free request. Text-only Task runs. Skills without scripts.
- `inoai setup` support, with a hidden key prompt and no `PATH` check.

No local tools, MCP servers, compaction, cost recording, or UI view of the stored history. The live check runs at feature acceptance with owner approval.

## External app connections (IP-0009)

**Purpose:** let the owner connect an Agent Instance to external apps through MCP servers listed in the runtime home's `connections.json`. See [ADR 0032](adr/0032-external-app-connections.md) and [Connections in INSTRUCTIONS.md](../INSTRUCTIONS.md#connections).

Delivered:

- `connections.json` (version 1) with `stdio` and `http` connections, a per-connection `allow` list, and `${NAME}` references to `.env`. inoai's own keys are refused, and literal secrets are rejected.
- `inoai connections validate|list`. Both read only the file and `.env` key names, and never open SQLite.
- A short-lived per-Turn `--mcp-config` file (`0600` in a `0700` folder) for Claude chat Turns and Task Runs. It is added on top of the owner's global MCP servers, and is removed on every exit path and at startup.
- Fail-closed handling: startup refuses an invalid file on Claude homes, and a Turn fails with `turn_failed reason=connections_invalid`.
- `connection_status` events, failure notes in replies and `result.md`, a `/inoai status` Connections line, and a read-only Connections block in the UI profile view.

Claude homes only. Other providers ignore the file with a startup warning. Memory Reviews stay tool-free. No REST connections, OAuth, or UI and Discord management. (IP-0013 later added `anthropic-api` homes.)

## OpenAI-compatible API runtime (IP-0010)

**Purpose:** add `AGENT_PROVIDER=openai-compatible`, a fifth Agent Runtime. inoai runs its own agent loop against any OpenAI-compatible `/chat/completions` endpoint, with NVIDIA NIM as the default, and runs local file and shell tools under owner approval. See [ADR 0033](adr/0033-openai-compatible-runtime.md) and [the provider section in INSTRUCTIONS.md](../INSTRUCTIONS.md#openai-compatible-api).

This narrows the V1 "no API" boundary again. It still applies to the `codex` and `claude` providers: their credential rules are unchanged. Only `anthropic-api` and `openai-compatible` use an API key. ADR 0033 supersedes ADR 0030 Q2 and Q3 for this provider only.

Delivered:

- Settings `OPENAI_COMPATIBLE_BASE_URL` (default `https://integrate.api.nvidia.com/v1`), `OPENAI_COMPATIBLE_API_KEY` (required unless the base URL is loopback), `OPENAI_COMPATIBLE_MODEL` (required), `OPENAI_COMPATIBLE_REASONING_EFFORT` (optional), and `OPENAI_COMPATIBLE_MAX_TOKENS` (default 16384). Other homes ignore them with a warning that names the setting only.
- A `fetch` client with an SSE parser, no SDK, and no redirects. A startup `GET /models` check that spends no tokens.
- A Turn loop with at most 25 requests and 30 minutes per Turn, fixed stop notices, and a stub stored after tool rounds.
- Six Local Tools: `read_file`, `list_dir`, `search_files`, `write_file`, `edit_file`, and `run_shell`. Protected paths, safe reads and writes, value-shaped secret masking, and output caps.
- Owner Discord Tool Approval cards for every write, edit, and shell command in chat, through the provider-neutral `ToolApprovals` port and `LocalToolApprovalRelay`. Shared approval recovery and live maintenance accept the new summary. The restart notice is neutral for every provider.
- Task Runs with reads, plus writes only inside the run's result folder. No shell and no cards.
- History in the existing `agent_history` tables with no schema change, Memory Review as one tool-free request, token usage, and `inoai setup` support.

No images, web tools, MCP tools, OS sandbox, auto-approve, compaction, cost recording, skill scripts, or Postgres support. The owner ran the live NIM check and accepted the feature on 2026-12-02. `moonshotai/kimi-k3.1-pro` passed the startup check, chat, and a multi-round tool Turn, then NIM returned HTTP 529 "Service temporarily overloaded" repeatedly. The remaining steps passed on `mistralai/mistral-large-4-1t-a52b`. A model list with a fallback model is backlog item BL-0071.

## Antigravity CLI runtime (IP-0012)

**Purpose:** add `AGENT_PROVIDER=antigravity`, a sixth Agent Runtime that runs the owner's installed and signed-in Antigravity CLI (`agy`) headlessly, with no API key. See [ADR 0034](adr/0034-antigravity-runtime.md) and [the provider section in INSTRUCTIONS.md](../INSTRUCTIONS.md#antigravity).

Delivered:

- Optional settings `ANTIGRAVITY_MODE` (`accept-edits` or `auto`, chat only), `ANTIGRAVITY_MODEL` (checked against `agy models` at startup), and `ANTIGRAVITY_EFFORT`. Other providers refuse them.
- `AntigravityRuntime`: the prompt on stdin, sessions bound to `agy` conversation IDs, the persona before every prompt, usage, denial notices, failure mapping, cancel, and global FIFO.
- Session-only permission settings on every run: chat refuses writes, shell, web, and MCP tools through ask rules unless the owner opts in; Task Runs deny shell and project writes and allow only the result folder; every run denies the home's `.env`. A working folder that contains the runtime home is refused at startup.
- A clear notice when `agy` ends a Turn because it refused a tool.
- Memory Review in a temporary folder with every tool denied.
- `inoai setup` support and an opt-in live test (`INOAI_LIVE_AGY=1`).

No Connections, ACP mode, sandbox setting, remote agents, or projects. `agy` has no headless normal mode, so the permission rules come from inoai (ADR 0034).

## Connections on Anthropic API homes (IP-0013)

**Purpose:** let `anthropic-api` homes use `connections.json` (IP-0009) through Anthropic's server-side MCP connector. See [ADR 0035](adr/0035-connections-on-api-and-antigravity.md) and [Connections on Anthropic API homes in INSTRUCTIONS.md](../INSTRUCTIONS.md#connections-on-anthropic-api-homes).

Delivered:

- Provider rules on `anthropic-api` homes: `http` connections only, `url` written starting with `https://`, and at most one `Authorization: Bearer ${NAME}` header. Startup, Turns, `inoai connections validate`, `/inoai status`, and the UI apply them.
- `mcp_servers` (URL and bearer token, never stored) and one `mcp_toolset` per connection, with the `mcp-client-2026-09-15` beta, in chat Turns and Task Runs. The allow list maps to toolset configs.
- Connection toolsets frozen per thread with the system prompt; the failure kind `connections_changed` when a frozen connection leaves the file.
- Statuses from tool listings and successful tool results; `unknown` adds no reply note on non-Claude homes.
- An opt-in live test (`INOAI_LIVE_ANTHROPIC_MCP=1`).

`antigravity` was dropped after a probe: `agy` refuses `mcpServers` in `--settings`, and its only MCP sources are the owner's own configuration (BL-0082). No `stdio` servers, custom headers, or OAuth on `anthropic-api` homes.
