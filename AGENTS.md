# AGENT Guidelines

Use this file as the first routing guide when working in this repository.

inoai is a local TypeScript bridge between a chat transport and a coding-agent runtime. V1 uses Discord with Codex CLI (the owner's ChatGPT sign-in) or, from Phase 5a, Claude CLI (the owner's Claude subscription sign-in), or, from Phase 5b, OpenCode (its configured provider; free OpenCode Zen today), or, from IP-0007, the Anthropic Messages API (`anthropic-api`, with a Console API key in the runtime home's `.env`), or, from IP-0010, any OpenAI-compatible chat completions endpoint (`openai-compatible`, NVIDIA NIM by default, with its key in the runtime home's `.env`). The `codex` and `claude` providers never use the OpenAI or Anthropic API or an API key ([ADR 0030](docs/adr/0030-anthropic-api-runtime.md), [ADR 0033](docs/adr/0033-openai-compatible-runtime.md)).

## Trinary Agents workflow

Use the installed `trinary-agents` skill for the active Agent Tasks phase. Its
`trinary-workspace/` holds the approved feature plan, task briefs, statuses,
dashboard, and append-only handoffs; these stay local and ignored. Only
`trinary-workspace/backlog/` is committed so the team can share backlog items.
The feature and task READMEs are the source of truth for this phase.

The project-manager selects one dependency-free task at a time, changes task
status, and records handoffs. A worker implements only the assigned scope and
returns evidence. An independent reviewer checks the diff and returns a
verdict. The project-manager processes the verdict before selecting the next
task. Follow the skill's task cycle and human acceptance gate.

## Source of truth

- Read `INSTRUCTIONS.md` for setup, commands, and operations.
- Read `docs/discord-codex-cli-harness-proposal.md` for V1 behavior and boundaries.
- Read `docs/implementation-phases.md` before implementation work.
- Read `docs/sqlite-schema.md` before changing persistence.
- Read `CONTEXT.md` for domain terms and `docs/archived/plan-review.md` for accepted historical decisions; check the current ADRs for authoritative decisions.
- For the Agent Tasks phase, read the approved feature and task READMEs in `trinary-workspace/` before changing code.
- For SPA UI decisions, also read `docs/archived/spa-agent-ui-phase-plan.md`, `docs/adr/0021-health-timeline-history.md`, and `docs/adr/0026-ui-writes-tasks-directly.md`.
- For chat-proposed Tasks, read `docs/adr/0027-chat-proposed-tasks.md`.
- For Roles and the Equipped Role, read `docs/adr/0031-equippable-roles.md`.
- For external app connections (MCP servers in `connections.json`), read `docs/adr/0032-external-app-connections.md`.
- For the `openai-compatible` runtime, its local tools, and tool approvals, read `docs/adr/0033-openai-compatible-runtime.md`.
- Do not start live SPA data-bound tasks until the fixture-driven prototype has
  explicit human approval in its task handoff.

## Task workflow

Before starting a Trinary task, read its README, check `depends_on` and
`status`, and read the latest handoffs. The project-manager owns workflow
records. Workers and reviewers return handoff content without changing task
status, dependencies, or canonical handoff files.

## Architecture

- The portable core and the local SPA UI are separate applications.
- A deployment folder contains the core executable, sibling SPA UI bundle, and one or more ignored `inoai-connect*` runtime homes (older homes may use `.inoai-connect*`).
- Each runtime home is an independent Agent Instance with its own `.env`, `agent.md`, `roles/` folder, optional `connections.json`, SQLite archive, Memory, approvals, and lock file.
- An Agent Instance has at most one Equipped Role (ADR 0031). The role file `roles/<role-id>.md` is appended after `agent.md` and ranks below it and inoai safety rules. Only the owner equips a role, from Discord, the CLI, or the UI; the agent cannot change its own role. Bootstrap copies the vendored awesome-copilot role catalog (MIT) only when it creates `roles/`.
- Each runtime home selects one chat transport and one agent-runtime provider. Discord is the only V1 transport; Codex, Claude CLI (Phase 5a), OpenCode (Phase 5b), the Anthropic API (`anthropic-api`, IP-0007), and an OpenAI-compatible API (`openai-compatible`, IP-0010) are the V1 agent runtimes. Provider seams are deliberately narrow for later adapters.
- The `openai-compatible` runtime runs inoai's own tool loop (ADR 0033). It reads the project folder without asking. A write, edit, or shell command in chat runs only after the owner clicks **Approve** on a Discord card. Task Runs may change files only inside their result folder and never run shell commands. Approved shell commands are not sandboxed.
- The SPA UI reads the selected runtime home's SQLite file, Task `result.md` files, role files in `roles/`, and `connections.json` (ADR 0032; only each connection's name, type, allow list, and status reach UI data). Its only writes are Task create, edit, run now, pause, resume, and cancel (ADR 0026), and role equip and unequip (ADR 0031), through short-lived SQLite connections. Everything else is read-only. It never creates `roles/` or role files, and it never writes `connections.json`. It must never read `.env` or expose credentials, and UI data carries no role text.
- The UI server listens on `127.0.0.1` by default. An explicit `--host` may bind it to one private LAN IPv4 address. Every request must use the bound address and port in `Host`; the loopback default also accepts `localhost:<port>`. Other hosts get 403 on every path. `/` accepts GET and HEAD, and `/api/ui-data` accepts GET; other methods get 405. Unknown paths get 404. The write routes are the `/api/tasks` routes (ADR 0026), `POST /api/role/equip`, and `POST /api/role/unequip` (ADR 0031). Each write passes the Host, Origin, Content-Type, token, and 32 KB body checks in that order. LAN mode has no password, so any device that can reach it can read UI data, change Tasks, and switch the role.

### Live SQLite maintenance

- While the Agent Instance is running, the local CLI supports `allowlist:add`, `allowlist:disable`, `memory add`, `memory delete`, read-only `memory list`, `role equip`, `role unequip`, and read-only `role list` and `role show` (ADR 0031) through short-lived maintenance connections. Use `--connect-dir` to select the runtime home.
- The Runtime Home Lock remains held by the runtime. Do not stop or restart it, remove or alter its lock, or edit its SQLite files directly to run these commands.
- SQLite allows one writer at a time. A maintenance write can wait up to the 5-second busy timeout; if it returns the retryable busy error, retry the command. The CLI does not queue the operation indefinitely.
- Allowlist changes affect later authorization checks. Memory and role changes affect later prompt composition only; they do not change an already-composed or in-flight Turn. `memory list`, `role list`, and `role show` are read-only. A role write on a database without `role_equips` fails with `Start the Agent Instance once to upgrade its database.`
- `connections validate` and `connections list` (ADR 0032) read only `connections.json` and `.env` and never open SQLite, so they are safe while the Agent Instance runs and need no maintenance connection.
- This support does not extend to other database-writing commands or IPC. The SPA UI writes only Tasks (ADR 0026) and the Equipped Role (ADR 0031); all other UI data remains read-only. Stopped and fresh homes retain their normal startup behavior.

## Technical English

Use short, direct sentences in planning documents, tasks, handoffs, ADRs, and
agent instructions. Use one term for one concept. Prefer active voice and
common words. Keep paths, identifiers, and command names exact. State
conditions, actions, and expected results clearly.

## Working rules

- Follow the project-local Trinary skill for its workflow records and role boundaries.
- Keep edits scoped to the assigned task. Do not overwrite another agent's work unless the task explicitly requires it.
- Prefer project-local commands and documentation over global memory.
- Treat SQLite as the durable source of truth. Preserve audit fields and use soft deletion; do not introduce physical deletes for persisted records.
- Keep per-Session turns FIFO. Never process two turns for the same Agent Session concurrently.
- Chat-proposed Tasks need an owner click on their confirm card (ADR 0027). Store a proposal in `task_proposals` and change `tasks` only on confirm. Accept `inoai-task` blocks only from owner turns in normal conversations. Never archive or post the raw block.
- Preserve the configured CLI's skills, MCP servers, sandbox, and approval policy. Never silently elevate permissions.
- Every bot ignores bot-authored messages. Cross-agent mentions inside a thread are not handoffs.
- Keep secrets out of SQLite, logs, Discord, UI data, and committed files.
- Exception: on `openai-compatible` homes, `agent_history` stores tool arguments verbatim (approved commands, paths, and write contents) and tool results with only value-shaped secrets masked (ADR 0033). inoai's own configuration handling never writes API keys to SQLite, but a key that an approved command or a file read prints is stored there unless it matches a masked key shape (`nvapi-`, `sk-`, and the other shapes in ADR 0033 "Masking").
- Do not modify global Codex, Claude, or OpenCode configuration as part of this project.

## Handoff

The project-manager records timestamped handoffs in the assigned Trinary task's
`handoffs/` folder. Keep them append-only. If blocked, record the reason and
the needed human action in a project-manager handoff.

## Project phase workflow

1. Start a phase on a feature branch. Use the Trinary skill to clarify material decisions and record the approved plan.
2. Split the plan into dependency-tracked tasks. Set only tasks with completed dependencies to `ready`.
3. Dispatch one worker and one independent reviewer per task. The project-manager records their handoffs and status changes.
4. Run the integrated acceptance checks after all tasks are done. Record the human's final acceptance separately.
5. Do not push, merge, or publish without the user's explicit request.

## Coding guidelines

### Think before coding

- State assumptions. Surface meaningful alternatives and tradeoffs rather than silently choosing one.
- Ask when a missing decision materially changes scope, safety, or architecture.
- Define success criteria and a brief verification plan for multi-step work.

### Simplicity first

- Build the minimum that solves the requested problem.
- Do not add speculative flexibility, single-use abstractions, or unrelated error handling.
- Prefer existing project patterns and Node built-ins before new dependencies.

### Surgical changes

- Touch only files and lines needed for the task.
- Do not refactor or clean up unrelated code.
- Remove only imports, variables, or functions made unused by the current change.

### Goal-driven execution

For non-trivial work, state concise verifiable steps:

```text
1. <step> → verify: <check>
2. <step> → verify: <check>
```

Add or update the smallest focused test for non-trivial behavior. Use isolated temporary runtime homes in tests; never read or modify a developer's repository-root `inoai-connect*` or `.inoai-connect*` data.

## Runtime personality

This file is repository guidance, not an agent persona. The core copies a default template into each runtime home's `agent.md` and supplies that file to the selected Agent Runtime. Edit the runtime `agent.md` for the instance's base identity and rules. For a switchable working mode such as planner or reviewer, equip a Role from the runtime home's `roles/` folder (ADR 0031).

## V1 boundaries

V1 targets macOS, owner-only access, local SQLite, Discord, Codex, Claude CLI (Phase 5a), OpenCode (Phase 5b), the Anthropic API runtime (IP-0007, ADR 0030), the OpenAI-compatible API runtime (IP-0010, ADR 0033), and the accepted implementation phases. Only `anthropic-api` and `openai-compatible` use an API key; the `codex` and `claude` providers stay on subscription sign-in. The SPA UI writes only Tasks (ADR 0026) and the Equipped Role (ADR 0031), and stays on loopback unless explicitly bound to a private LAN address. The Agent Tasks phase is active. IP-0003 delivered chat-proposed Tasks (ADR 0027) and was accepted on 2026-10-24. IP-0008 delivered Equippable Roles (ADR 0031): one owner-chosen role per Agent Instance, on the SQLite store only. It was accepted on 2026-11-13. IP-0009 delivered Connections (ADR 0032): per-home MCP servers in `connections.json`, with secrets referenced from `.env`, for Claude homes only. Other providers ignore the file with a startup warning. It was accepted on 2026-11-14. IP-0010 delivered the OpenAI-compatible API runtime (ADR 0033): inoai's own tool loop against an OpenAI-compatible endpoint, NVIDIA NIM by default, with owner-approved file writes and shell commands. It was accepted on 2026-12-02. IP-0010 delivers the `openai-compatible` runtime with local tools and Discord tool approvals (ADR 0033). Defer Internet UI access, family access, cross-Agent-Instance Memory sharing, and other adapters until their phase is explicitly started.
