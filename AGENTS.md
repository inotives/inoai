# AGENT Guidelines

Use this file as the first routing guide when working in this repository.

inoai is a local TypeScript bridge between a chat transport and a locally authenticated coding-agent CLI. V1 uses Discord with Codex CLI (the owner's ChatGPT sign-in) or, from Phase 5a, Claude CLI (the owner's Claude subscription sign-in), or, from Phase 5b, OpenCode (its configured provider; free OpenCode Zen today). Codex and Claude never use the OpenAI or Anthropic API.

## Trinary workflow

Feature work uses the Trinary skills in `.agents/skills/`. Claude Code loads
them through symlinks in `.claude/skills/`. Each `SKILL.md` defines its process:

- `trinary-agents`: multi-task features.
- `trinary-rapid`: small features and fixes of about five steps or fewer.
- `trinary-tweak`: interactive polish with the human.

These points are specific to this repository:

- Use this repository's copies, not a plugin or personal install. The records must match the versions pinned in `skills-lock.json`.
- `trinary-workspace/` is local and ignored. Only `trinary-workspace/backlog/` is committed, so the team can share backlog items. There is no plan commit: record the approved checks' SHA-256 as the skill describes.
- A code feature's `## Verify` section includes `npm test` and `npm run architecture:check`, plus a command that proves the feature end to end. Add `npm run test:standalone` when the change affects dependencies or the standalone build.
- Tell subagents not to commit, push, or edit workspace records.
- Feature folders with `tasks/*/handoffs/` use the older 1.x format. Do not convert or edit them.

## Source of truth

- Read `INSTRUCTIONS.md` for setup, commands, and operations.
- Read `docs/discord-codex-cli-harness-proposal.md` for V1 behavior and boundaries.
- Read `docs/implementation-phases.md` before implementation work.
- Read `docs/sqlite-schema.md` before changing persistence.
- Read `CONTEXT.md` for domain terms and `docs/archived/plan-review.md` for accepted historical decisions; check the current ADRs for authoritative decisions.
- For the Agent Tasks phase, read the approved plan (`README.md`), `tasks.md`, and `progress.md` in the feature's `trinary-workspace/features/` folder before changing code.
- For SPA UI decisions, also read `docs/archived/spa-agent-ui-phase-plan.md`, `docs/adr/0021-health-timeline-history.md`, and `docs/adr/0026-ui-writes-tasks-directly.md`.
- For chat-proposed Tasks, read `docs/adr/0027-chat-proposed-tasks.md`.
- Do not start live SPA data-bound tasks until the fixture-driven prototype has
  explicit human approval in the feature's `progress.md`.

## Task workflow

Before starting a Trinary task, read the feature plan, check the task's
`depends_on` and status in `tasks.md`, and read the latest `progress.md`
entries. The main agent builds the feature by default and owns the workflow
records. Subagents and reviewers return their results to the main agent.

## Architecture

- The portable core and the local SPA UI are separate applications.
- A deployment folder contains the core executable, sibling SPA UI bundle, and one or more ignored `.inoai-connect*` runtime homes.
- Each runtime home is an independent Agent Instance with its own `.env`, `agent.md`, SQLite archive, Memory, approvals, and lock file.
- Each runtime home selects one chat transport and one agent-runtime provider. Discord is the only V1 transport; Codex, Claude CLI (Phase 5a), and OpenCode (Phase 5b) are the V1 agent runtimes. Provider seams are deliberately narrow for later adapters.
- The SPA UI reads the selected runtime home's SQLite file and Task `result.md` files. Its only writes are Task create, edit, run now, pause, resume, and cancel, through short-lived SQLite connections (ADR 0026). Everything else is read-only. It must never read `.env` or expose credentials.
- The UI server listens on `127.0.0.1` by default. An explicit `--host` may bind it to one private LAN IPv4 address. Every request must use the bound address and port in `Host`; the loopback default also accepts `localhost:<port>`. Other hosts get 403 on every path. `/` accepts GET and HEAD, and `/api/ui-data` accepts GET; other methods get 405. Unknown paths get 404. LAN mode has no password, so any device that can reach it can read UI data and change Tasks.

### Live SQLite maintenance

- While the Agent Instance is running, the local CLI supports `allowlist:add`, `allowlist:disable`, `memory add`, `memory delete`, and read-only `memory list` through short-lived maintenance connections. Use `--connect-dir` to select the runtime home.
- The Runtime Home Lock remains held by the runtime. Do not stop or restart it, remove or alter its lock, or edit its SQLite files directly to run these commands.
- SQLite allows one writer at a time. A maintenance write can wait up to the 5-second busy timeout; if it returns the retryable busy error, retry the command. The CLI does not queue the operation indefinitely.
- Allowlist changes affect later authorization checks. Memory changes affect later prompt composition only; they do not change an already-composed or in-flight Turn. `memory list` is read-only.
- This support does not extend to other database-writing commands or IPC. The SPA UI writes only Tasks (ADR 0026); all other UI data remains read-only. Stopped and fresh homes retain their normal startup behavior.

## Technical English

Use short, direct sentences in planning documents, tasks, progress entries, ADRs, and
agent instructions. Use one term for one concept. Prefer active voice and
common words. Keep paths, identifiers, and command names exact. State
conditions, actions, and expected results clearly.

## Working rules

- Follow the project-local Trinary skill for its workflow records and hard limits.
- Keep edits scoped to the assigned task. Do not overwrite another agent's work unless the task explicitly requires it.
- Prefer project-local commands and documentation over global memory.
- Treat SQLite as the durable source of truth. Preserve audit fields and use soft deletion; do not introduce physical deletes for persisted records.
- Keep per-Session turns FIFO. Never process two turns for the same Agent Session concurrently.
- Chat-proposed Tasks need an owner click on their confirm card (ADR 0027). Store a proposal in `task_proposals` and change `tasks` only on confirm. Accept `inoai-task` blocks only from owner turns in normal conversations. Never archive or post the raw block.
- Preserve the configured CLI's skills, MCP servers, sandbox, and approval policy. Never silently elevate permissions.
- Every bot ignores bot-authored messages. Cross-agent mentions inside a thread are not handoffs.
- Keep secrets out of SQLite, logs, Discord, UI data, and committed files.
- Do not modify global Codex, Claude, or OpenCode configuration as part of this project.

## Progress log and blockers

Record completed tasks, reviews, blockers, and acceptance in the feature's
`progress.md`. Keep it append-only. If blocked, set the task to `blocked` and
record the reason, the options, and the needed human action.

## Project phase workflow

1. Start a phase on a feature branch. Use the Trinary skill to clarify material decisions, then get one human approval for the plan and tasks together.
2. Split the plan into dependency-tracked tasks. Start a task only when every task in its `depends_on` is `done`.
3. Build, check, and commit one task at a time. Give a task its own independent review only when the plan marks it as risky.
4. After all tasks are done, run the approved verify commands. Then get one independent review of the whole feature.
5. Record the human's final acceptance separately. Only the human can accept.
6. Do not push, merge, or publish without the user's explicit request.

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

Add or update the smallest focused test for non-trivial behavior. Use isolated temporary runtime homes in tests; never read or modify a developer's repository-root `.inoai-connect*` data.

## Runtime personality

This file is repository guidance, not an agent persona. The core copies a default template into each runtime home's `.inoai-connect*/agent.md` and supplies that file to the selected Agent Runtime. Edit the runtime `agent.md` for role-specific behavior such as planner or designer.

## V1 boundaries

V1 targets macOS, owner-only access, local SQLite, Discord, Codex, Claude CLI (Phase 5a), OpenCode (Phase 5b), and the accepted implementation phases. The SPA UI writes only Tasks (ADR 0026) and stays on loopback unless explicitly bound to a private LAN address. The Agent Tasks phase is active. IP-0003 delivered chat-proposed Tasks (ADR 0027) and was accepted on 2026-10-24. Defer Internet UI access, family access, cross-Agent-Instance Memory sharing, and other adapters until their phase is explicitly started.
