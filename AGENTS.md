# AGENT Guidelines

Use this file as the first routing guide when working in this repository.

## What belongs in this file

Every agent session loads this file before the first message, so each line costs tokens on every turn. Keep only facts an agent cannot find on its own, hard limits, required approvals, and pointers to where the details live.

Record project updates where they belong, not here:

- Plans, progress, decisions, and reports for a feature: `trinary-workspace/`.
- Ideas and bugs for later: `trinary-workspace/backlog/`.
- Architecture decisions: a new ADR in `docs/adr/`.
- Phase status and delivery history: `docs/implementation-phases.md`.
- Setup, commands, and operations: `INSTRUCTIONS.md`.
- Layout, module boundaries, and internal contracts: `docs/repository-structure.md`.
- Domain terms: `CONTEXT.md`.

Change this file only when a new hard limit, approval, or routing pointer applies to all work in the repository. Give the reason with each rule, so a later reader can tell whether it still applies.

inoai is a local TypeScript bridge between a chat transport and a coding-agent runtime. V1 uses Discord with one of six runtimes: Codex CLI (the owner's ChatGPT sign-in), Claude CLI (the owner's Claude subscription sign-in), OpenCode (its configured provider), Antigravity CLI (`agy`, the owner's Google sign-in), the Anthropic Messages API (`anthropic-api`), or an OpenAI-compatible chat completions endpoint (`openai-compatible`, NVIDIA NIM by default). Only the two API runtimes use an API key, kept in the runtime home's `.env`. The `codex` and `claude` providers never use the OpenAI or Anthropic API or an API key ([ADR 0030](docs/adr/0030-anthropic-api-runtime.md), [ADR 0033](docs/adr/0033-openai-compatible-runtime.md)).

## Feature workflow

Feature work uses the trinary skills in `.agents/skills/`: `trinary-agents` for
multi-task features, `trinary-rapid` for small ones, and `trinary-tweak` for
interactive polish. Claude Code loads them through the symlinks in
`.claude/skills/`. Each `SKILL.md` defines the process. These points are
specific to this repository:

- Use this repository's copies: `trinary-agents`, not a plugin's
  `trinary-agents:trinary-agents`, and the same for the other two. A plugin or
  personal install can be a different version. The records here must match the
  version pinned in `skills-lock.json`.
- `trinary-workspace/` holds the plans, progress logs, and reports. It stays
  local and ignored. Only `trinary-workspace/backlog/` is committed, so the
  team can share backlog items.
- A code feature's `## Verify` section includes `npm run typecheck`,
  `npm run architecture:check`, and `npm test`, plus a command that proves the
  feature end to end when one exists.
- Work on a feature branch. Do not push, merge, or open a pull request unless the human asks, because those publish work the human owns.
- Tell subagents not to commit, push, or edit workspace records.
- If a subagent launch is denied, do not work around it. Ask the human how to
  do the review.
- Records made before the repository copies were added (IP-0001 to IP-0011,
  RF-0001 to RF-0003, and TW-0001) use the older format
  (`tasks/*/handoffs/`, `dashboard.html`, no `## Verify` section). They are
  history: do not convert or edit them.

## Source of truth

- Read `INSTRUCTIONS.md` for setup, commands, and operations.
- Read `docs/discord-codex-cli-harness-proposal.md` for V1 behavior and boundaries.
- Read `docs/implementation-phases.md` before implementation work.
- Read `docs/sqlite-schema.md` before changing persistence.
- Read `CONTEXT.md` for domain terms and `docs/archived/plan-review.md` for accepted historical decisions; check the current ADRs for authoritative decisions.
- For feature work, read the approved plan in `trinary-workspace/` before changing code.
- For SPA UI decisions, also read `docs/archived/spa-agent-ui-phase-plan.md`, `docs/adr/0021-health-timeline-history.md`, and `docs/adr/0026-ui-writes-tasks-directly.md`.
- For chat-proposed Tasks, read `docs/adr/0027-chat-proposed-tasks.md`.
- For Roles and the Equipped Role, read `docs/adr/0031-equippable-roles.md`.
- For external app connections (MCP servers in `connections.json`), read `docs/adr/0032-external-app-connections.md`, and `docs/adr/0035-connections-on-api-and-antigravity.md` for `anthropic-api` homes.
- For the `openai-compatible` runtime, its local tools, and tool approvals, read `docs/adr/0033-openai-compatible-runtime.md`.
- For the `antigravity` runtime and the permissions inoai sets on each `agy` run, read `docs/adr/0034-antigravity-runtime.md`.

## Architecture

- The portable core and the local SPA UI are separate applications.
- A deployment folder contains the core executable, sibling SPA UI bundle, and one or more ignored `inoai-connect*` runtime homes (older homes may use `.inoai-connect*`).
- Each runtime home is an independent Agent Instance with its own `.env`, `agent.md`, `roles/` folder, optional `connections.json`, SQLite archive, Memory, approvals, and lock file.
- An Agent Instance has at most one Equipped Role (ADR 0031). The role file `roles/<role-id>.md` is appended after `agent.md` and ranks below it and inoai safety rules. Only the owner equips a role, from Discord, the CLI, or the UI; the agent cannot change its own role. Bootstrap copies the vendored awesome-copilot role catalog (MIT) only when it creates `roles/`.
- Each runtime home selects one chat transport and one agent-runtime provider. Discord is the only V1 transport; Codex, Claude CLI (Phase 5a), OpenCode (Phase 5b), the Anthropic API (`anthropic-api`, IP-0007), an OpenAI-compatible API (`openai-compatible`, IP-0010), and Antigravity CLI (`antigravity`, IP-0012) are the V1 agent runtimes. Provider seams are deliberately narrow for later adapters.
- The `openai-compatible` runtime runs inoai's own tool loop (ADR 0033). It reads the project folder without asking. A write, edit, or shell command in chat runs only after the owner clicks **Approve** on a Discord card. Task Runs may change files only inside their result folder and never run shell commands. Approved shell commands are not sandboxed.
- The SPA UI reads the selected runtime home's SQLite file, Task `result.md` files, role files in `roles/`, and `connections.json` (ADR 0032; only each connection's name, type, allow list, and status reach UI data). Its only writes are Task create, edit, run now, pause, resume, and cancel (ADR 0026), and role equip and unequip (ADR 0031), through short-lived SQLite connections. Everything else is read-only. It never creates `roles/` or role files, and it never writes `connections.json`. It must never read `.env` or expose credentials, and UI data carries no role text.
- The UI server listens on `127.0.0.1` by default and binds only to one private LAN IPv4 address when `--host` names it. Its Host checks, routes, and write checks are in [`docs/repository-structure.md`](docs/repository-structure.md#ui-server); keep them when changing `src/ui/`.

### Live SQLite maintenance

While an Agent Instance runs, do not stop or restart it, remove or change its lock, or edit its SQLite files directly. Use only the live-maintenance commands in `INSTRUCTIONS.md` ([Commands while the agent runs](INSTRUCTIONS.md#commands-while-the-agent-runs)); no other database-writing command or IPC is supported against a running home.

## Technical English

Use short, direct sentences in planning documents, tasks, progress logs, ADRs, and
agent instructions. Use one term for one concept, as defined in `CONTEXT.md`,
so a term in a plan means the same thing in the code. Prefer active voice and
common words. Keep paths, identifiers, and command names exact.

## Working rules

- Do not overwrite another agent's uncommitted work; several agents can share this checkout.
- Treat SQLite as the durable source of truth. Preserve audit fields and use soft deletion, not physical deletes, because the archive is the owner's audit trail.
- Keep per-Session turns FIFO. Never process two turns for the same Agent Session concurrently: the runtimes resume one CLI session per Agent Session, and two turns would corrupt it.
- Chat-proposed Tasks need an owner click on their confirm card (ADR 0027). Store a proposal in `task_proposals` and change `tasks` only on confirm. Accept `inoai-task` blocks only from owner turns in normal conversations. Never archive or post the raw block.
- Preserve the configured CLI's skills, MCP servers, sandbox, and approval policy. Never silently elevate permissions.
- Exception: on `antigravity` homes inoai adds session-only ask and deny rules to every `agy` run (ADR 0034), because headless `agy` approves edits on its own. Never add a rule that allows more than ADR 0034 does.
- Every bot ignores bot-authored messages. Cross-agent mentions inside a thread are not handoffs.
- Keep secrets out of SQLite, logs, Discord, UI data, and committed files.
- Exception: on `openai-compatible` homes, `agent_history` stores tool arguments verbatim (approved commands, paths, and write contents) and tool results with only value-shaped secrets masked (ADR 0033). inoai's own configuration handling never writes API keys to SQLite, but a key that an approved command or a file read prints is stored there unless it matches a masked key shape (`nvapi-`, `sk-`, and the other shapes in ADR 0033 "Masking").
- Do not modify global Codex, Claude, or OpenCode configuration as part of this project. The owner's other work uses the same configuration.

## Scope and tests

Deliver what was asked, at the scope intended. If a better approach exists, say so in a sentence, then do the task as asked. Leave unrelated code alone: changes are reviewed by diff, and stray edits hide the real change. Prefer existing project patterns and Node built-ins to new dependencies, because the core is also built as a standalone executable (`scripts/build-standalone.mjs`).

Add or update a focused test for new behavior. Tests use isolated temporary runtime homes. They never read or change a repository-root `inoai-connect*` or `.inoai-connect*` folder, because those are a developer's real homes with a live `.env` and SQLite archive.

## Runtime personality

This file is repository guidance, not an agent persona. The core copies a default template into each runtime home's `agent.md` and supplies that file to the selected Agent Runtime. Edit the runtime `agent.md` for the instance's base identity and rules. For a switchable working mode such as planner or reviewer, equip a Role from the runtime home's `roles/` folder (ADR 0031).

## V1 boundaries

V1 targets macOS, owner-only access, local SQLite, Discord, and the six runtimes above. The SPA UI writes only Tasks (ADR 0026) and the Equipped Role (ADR 0031), and stays on loopback unless explicitly bound to a private LAN address. Connections (ADR 0032) apply to Claude homes and, through Anthropic's MCP connector, to `anthropic-api` homes (ADR 0035); other providers ignore `connections.json` with a startup warning. Delivered phases and their status are in `docs/implementation-phases.md`. Internet UI access, family access, cross-Agent-Instance Memory sharing, and other adapters wait until their phase is explicitly started.
