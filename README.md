<p align="center">
  <img src="logo.svg" alt="inoai logo" width="160">
</p>

<h1 align="center">inoai</h1>

<p align="center">
  A local Discord bridge to your own signed-in coding-agent CLI (Codex, Claude Code, OpenCode, or Antigravity), or to the Anthropic API or an OpenAI-compatible API with your own API key.
</p>

<p align="center">
  <img alt="Status: V1 in progress" src="https://img.shields.io/badge/status-V1%20in%20progress-white?style=for-the-badge&labelColor=000000">
  <img alt="Runtime: Node.js 26" src="https://img.shields.io/badge/runtime-node.js%2026-white?style=for-the-badge&labelColor=000000">
  <img alt="Language: TypeScript" src="https://img.shields.io/badge/language-typescript-white?style=for-the-badge&labelColor=000000">
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-white?style=for-the-badge&labelColor=000000">
</p>

<p align="center">
  <a href="INSTRUCTIONS.md">Instructions</a>
  ·
  <a href="docs/repository-structure.md">Architecture</a>
  ·
  <a href="docs/implementation-phases.md">Implementation Phases</a>
  ·
  <a href="docs/adr/">ADRs</a>
  ·
  <a href="CONTEXT.md">Domain Language</a>
</p>

---

## What It Is

inoai is a local personal-agent bridge. It connects a Discord bot to a coding-agent CLI that is already installed and signed in on your machine, or to the Anthropic API or an OpenAI-compatible API, and it keeps operational conversation history and durable agent Memory in local SQLite.

By default it drives the CLI you already use instead of calling a model API. Codex runs on your ChatGPT sign-in, Claude Code on your Claude subscription, OpenCode on whatever provider it is configured with, and Antigravity (`agy`) on your Google sign-in. With the `codex` and `claude` providers, inoai never calls the OpenAI or Anthropic API. With the `codex`, `claude`, and `opencode` providers, inoai never loosens the CLI's own permission policy. With `antigravity`, inoai sets each run's permissions itself, because `agy` approves edits on its own when run headless: chat refuses writes, shell, web, and MCP tools unless you opt in ([ADR 0034](docs/adr/0034-antigravity-runtime.md)). The separate `anthropic-api` provider calls the Anthropic Messages API directly with a Console API key from the runtime home's `.env`, billed to that key's organization ([ADR 0030](docs/adr/0030-anthropic-api-runtime.md)). The separate `openai-compatible` provider runs inoai's own agent loop against an OpenAI-compatible chat completions endpoint, NVIDIA NIM by default. It uses its own key from the runtime home's `.env`, and the endpoint bills or rate-limits that key's account ([ADR 0033](docs/adr/0033-openai-compatible-runtime.md)).

- An `@inoai` mention starts a dedicated Discord thread, and follow-ups in that thread continue the same Agent Session.
- SQLite records users, sessions, messages, events, approvals, daily Recaps, and shared Memory, with audit fields and soft deletion in each runtime home.
- A complete, safe Codex command request can show owner-only Discord **Approve** / **Reject** buttons for that one live request. On Codex, Claude, and OpenCode homes, file changes, network or extra permission requests, malformed previews, and Claude/OpenCode prompts still fail closed.
- On `openai-compatible` homes, the agent reads the project folder without asking. Each file write, edit, and shell command shows the exact change or command on an owner-only Discord card and runs once only after **Approve**. Approved shell commands are not sandboxed ([ADR 0033](docs/adr/0033-openai-compatible-runtime.md)).
- A silent Daily Memory Review turns each Agent Session's new Messages into a Recap and, when warranted, shared Memory.
- Owner-only Tasks run once on command or recur on a whole-hour or whole-day interval. Each Task has its own Discord thread and Agent Session.
- The owner can equip one Role per Agent Instance, a switchable working mode such as a planner or a reviewer, from Discord, the CLI, or the UI. New runtime homes get a catalog of 202 roles converted from [github/awesome-copilot](https://github.com/github/awesome-copilot) ([Credits](#credits)).
- A Claude home can connect the agent to external apps through MCP servers listed in its own `connections.json`, with a tool allow list per connection and secrets referenced from `.env` ([ADR 0032](docs/adr/0032-external-app-connections.md)).
- A UI page, started with `npm start -- ui`, reads the selected runtime home's SQLite database, shows its connections read-only, and can manage Tasks and the equipped Role. It binds to loopback by default or one selected private LAN address with `--host`; SQLite is the core runtime's source of truth.

Status: Conversation workers, Codex, Claude CLI, OpenCode, the Anthropic API runtime, Daily Memory Review (Claude and Anthropic API homes in V1), Tasks, Roles, Connections (Claude homes), and the local UI are implemented. The runtime uses SQLite. PostgreSQL tools remain available for advanced testing; the later central reporting sink and V1 hardening remain.

## Quick Start (Codex)

On Apple Silicon, the [standalone macOS CLI](INSTRUCTIONS.md#standalone-macos-cli)
runs without installing Node or cloning this repository. It guides you through
creating an agent and starts the agent and UI together.

For a source checkout, you need Node.js 22.23.4+, 24.22.1+, or 26.12.1+ on
macOS (`.nvmrc` pins 26.12.1), a Discord bot, and a signed-in `codex` CLI.

```bash
npm install
npm run build
npm run validate                      # creates inoai-connect/ and lists missing settings
cp .env.sample inoai-connect/.env     # then edit it with your local Discord values
npm run validate
npm start
```

For Claude, OpenCode, the Anthropic API, skills, Roles, Connections, Tasks, the local UI, the Heartbeat Supervisor, and all commands, see [INSTRUCTIONS.md](INSTRUCTIONS.md).

## Documentation

| Document | Contents |
| --- | --- |
| [INSTRUCTIONS.md](INSTRUCTIONS.md) | Setup per provider, commands, Roles, Connections, Tasks, Heartbeat Supervisor, Daily Memory Review, upgrading agent CLIs, development. |
| [docs/repository-structure.md](docs/repository-structure.md) | Core model, runtime home and lock, Discord rules, source layout, module boundaries. |
| [CONTEXT.md](CONTEXT.md) | Domain language. |
| [docs/discord-codex-cli-harness-proposal.md](docs/discord-codex-cli-harness-proposal.md) | V1 behavior and boundaries. |
| [docs/implementation-phases.md](docs/implementation-phases.md) | Implementation phases and delivery status. |
| [docs/adr/](docs/adr/) | Architecture decision records. |
| [docs/sqlite-schema.md](docs/sqlite-schema.md) | Runtime SQLite schema. |
| [docs/postgres-local.md](docs/postgres-local.md) | Advanced PostgreSQL tools. |
| [AGENTS.md](AGENTS.md) | Contributor and coding-agent guidelines. `CLAUDE.md` loads it for Claude Code. |
| [.agents/skills/](.agents/skills/) | Repository trinary skills (`trinary-agents`, `trinary-rapid`, `trinary-tweak`) for feature work, pinned in `skills-lock.json` and linked from `.claude/skills/`. |

Deferred after V1: Slack and Telegram adapters; Internet UI access and cross-instance Memory sharing; multi-step Task loops and calendar schedules; cross-machine backups and Windows/Linux release packages.

## Credits

The role catalog in `src/inoai/roles/catalog/` is converted from the agents in [github/awesome-copilot](https://github.com/github/awesome-copilot) at commit `222eba62d518c27317e917c92e3ec1a7e6729455`. awesome-copilot is licensed under the MIT License, Copyright GitHub, Inc. See [licenses/awesome-copilot-LICENSE.md](licenses/awesome-copilot-LICENSE.md) for the license and [src/inoai/roles/catalog-vendoring.md](src/inoai/roles/catalog-vendoring.md) for the vendoring report. The conversion is described in [ADR 0031](docs/adr/0031-equippable-roles.md).
