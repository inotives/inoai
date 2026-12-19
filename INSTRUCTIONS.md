# inoai instructions

This guide covers setup, commands, and operations for inoai. For an overview,
see [README.md](README.md). For the architecture and folder layout, see
[docs/repository-structure.md](docs/repository-structure.md).

## Contents

- [Standalone macOS CLI](#standalone-macos-cli)
- [Dependencies](#dependencies)
- [Installation](#installation)
  - [Local database](#local-database)
- [Setup](#setup)
  - [Codex (default runtime home)](#codex-default-runtime-home)
  - [Agent profile](#agent-profile)
  - [Skills](#skills)
  - [Claude](#claude)
  - [OpenCode](#opencode)
  - [Antigravity](#antigravity)
  - [Anthropic API](#anthropic-api)
  - [OpenAI-compatible API](#openai-compatible-api)
- [Common Commands](#common-commands)
  - [Commands while the agent runs](#commands-while-the-agent-runs)
- [Roles](#roles)
  - [Role files](#role-files)
  - [Role catalog](#role-catalog)
  - [Role commands](#role-commands)
  - [Roles in the UI](#roles-in-the-ui)
  - [How a role applies](#how-a-role-applies)
  - [Role live check](#role-live-check)
- [Connections](#connections)
  - [Connections file](#connections-file)
  - [Secrets in .env](#secrets-in-env)
  - [Connections commands](#connections-commands)
  - [How connections apply](#how-connections-apply)
  - [Connections on Anthropic API homes](#connections-on-anthropic-api-homes)
  - [Connection status](#connection-status)
  - [Connection failures](#connection-failures)
  - [Connections limits](#connections-limits)
  - [Connections live check](#connections-live-check)
- [Tasks](#tasks)
  - [Tasks from chat](#tasks-from-chat)
  - [Tasks in the UI](#tasks-in-the-ui)
- [Heartbeat Supervisor](#heartbeat-supervisor)
  - [Prepare and test in the foreground](#prepare-and-test-in-the-foreground)
  - [Active setup: one-command service deployment](#active-setup-one-command-service-deployment)
  - [Logs and failure behavior](#logs-and-failure-behavior)
  - [Low-level LaunchAgent controls](#low-level-launchagent-controls)
  - [Service controls](#service-controls)
  - [Isolated acceptance checks](#isolated-acceptance-checks)
- [Runtime Behavior](#runtime-behavior)
- [Daily Memory Review](#daily-memory-review)
  - [Memory proposals](#memory-proposals)
  - [Memory in prompts](#memory-in-prompts)
  - [Memory commands](#memory-commands)
- [Upgrading agent CLIs](#upgrading-agent-clis)
- [Development](#development)

## Dependencies

```text
Node.js 22.23.4+, 24.22.1+, or 26.12.1+ for source builds (not needed for the standalone CLI)
macOS (V1 release target)
A Discord bot per concurrently running Agent Instance
One agent runtime per runtime home: a signed-in codex, claude, or opencode CLI, an Anthropic Console API key (anthropic-api), or an OpenAI-compatible endpoint and key (openai-compatible)
```

## Standalone macOS CLI

The standalone executable targets Apple Silicon Macs. It includes the inoai
runtime, web UI and skills installer; it does not need Node, npm, or a source
checkout at runtime. Install and sign in to the provider CLI you want to use
(Codex, Claude, or OpenCode) before setup, or have an Anthropic Console API
key ready for the `anthropic-api` provider, or an OpenAI-compatible endpoint,
key, and model ID ready for the `openai-compatible` provider. Create a Discord bot and obtain its
token, server ID, owner user ID and status channel ID. Use a different bot
for each concurrently running agent.

Build the executable on an Apple Silicon Mac with Node.js 22.23.4+, 24.22.1+,
or 26.12.1+. The executable embeds the Node that builds it, so the build
refuses an unpatched Node. `npm install` also refuses it (`.npmrc` sets
`engine-strict=true`):

```bash
npm install
npm run build:standalone
```

The executable is `dist/standalone/inoai`. Copy it to a directory on your
`PATH`, or invoke it by its full path. The build uses an ad-hoc signature, not
an Apple Developer signature or notarization. A downloaded copy may require
you to allow it in macOS Privacy & Security settings.

Third-party license notices are embedded in the executable. Run
`inoai --licenses` to view them; the build also writes
`dist/standalone/THIRD_PARTY_NOTICES.txt`. If the Node installation does not
include its `LICENSE` file beside the installation root, set
`INOAI_NODE_LICENSE` to that version's full Node license file when building.

Create an agent and follow the prompts:

```bash
inoai setup
inoai start --dir /path/to/agent --port 1133
```

Setup asks for a new agent data folder and a separate existing working folder.
For a `claude` agent, the working folder must not contain the agent data folder,
or `inoai start` refuses it.
It checks that the chosen provider executable exists, but does not check its
login state. For `anthropic-api` there is no executable to check: setup asks
for the API key instead, hidden as you type, writes it only to the agent's
`.env`, and sets `ANTHROPIC_API_MODEL=claude-opus-5-5`. For `openai-compatible`
setup asks for the base URL (Enter for the NVIDIA NIM default), the key (hidden;
Enter is allowed only for a loopback URL), the model ID, and the max tokens
(Enter for 16384). It writes them only to the agent's `.env`. Setup does not check
the key; the first start does. The bot token is hidden as you type and stored in the agent's
private `.env` file. Edit `agent.md` in the agent folder to customize the
starter profile. Setup never overwrites an existing agent folder.

The start command runs the agent and its UI in the foreground. It prints the UI
address; press Ctrl+C to stop both. The default UI port is 8989 and access is
limited to the Mac. To allow the UI on a private network, specify an address:

```bash
inoai start --dir /path/to/agent --port 1133 --host 192.168.1.10
```

LAN mode has no password: devices that can reach the UI can read its data,
change Tasks, and switch the role. Use a private LAN address assigned to this Mac.

New agents have no installed skills. Add and enable skills separately:

```bash
inoai skills add https://github.com/owner/repository --skill skill-name --dir /path/to/agent
inoai skills list --dir /path/to/agent
inoai skills enable skill-name --dir /path/to/agent
inoai memory list --dir /path/to/agent
inoai role list --dir /path/to/agent
```

Remote Git repository skills require Git on `PATH`. If it is missing, install
the macOS Command Line Tools with `xcode-select --install`. You do not need
Node or npm for skill installation. Review each skill before enabling it.

## Installation

```bash
npm install
npm run build
```

### Local database

Normal setup needs no PostgreSQL service or Docker. SQLite is the local source
of truth for startup, queue state, conversations, Memory, and recovery.
Normal validation and startup ignore `POSTGRES_*` settings; leftover keys are tolerated.

A later phase will send an asynchronous, one-way, redacted SQLite-to-PostgreSQL
copy for central reporting and backup. PostgreSQL will not own live work or
block local startup. This phase adds no sync queue, exporter, or dual writes.
See [ADR 0020](docs/adr/0020-local-sqlite-source-of-truth.md).

Existing `postgres:migrate`, `postgres:provision`, `postgres:test`, and
`postgres:integration` commands are explicit advanced/future tooling.
See [the PostgreSQL tooling guide](docs/postgres-local.md) for opt-in setup.

## Setup

Name a runtime home `inoai-connect` or `inoai-connect-<name>` so Finder and other folder tools show it. Existing dot-named homes (`.inoai-connect*`, `.robin-*`) keep working, and `--dir` accepts any folder name. A visible home is no longer hidden by its name: if it sits inside a Codex, Claude, or OpenCode working folder that is not ignored by Git, that CLI's own file search can see it and its `.env`. Keep homes outside the working folder, or ignore them in Git.

Give each concurrently running Agent Instance its own Discord bot and token. Reusing one token across runtime homes is only safe when just one of them runs at a time.

### Codex (default runtime home)

```bash
# The first validation creates inoai-connect/ with a blank .env and reports missing settings.
# An existing .inoai-connect/ is used instead when present.
npm run validate
cp .env.sample inoai-connect/.env
# Edit inoai-connect/.env with your local Discord values.
npm run validate
npm start
```

Set `DISCORD_STATUS_CHANNEL_ID` to the channel for the startup online notice; it never starts conversations. The older `DISCORD_ALLOWED_CHANNEL_ID` key is no longer accepted; update existing local runtime-home `.env` files before starting this version. The bot needs access to the status channel and to every channel where you start conversations, including permission to create threads.

`npm run validate` is offline. It checks the required settings, `CHAT_PROVIDER=discord`, `AGENT_PROVIDER` (`codex`, `claude`, `opencode`, `anthropic-api`, or `openai-compatible`), a well-formed optional `CLAUDE_MODEL`, a well-formed optional `CLAUDE_ALLOWED_TOOLS` (Claude homes only), an optional `CLAUDE_PROMPT_CACHE_TTL` that is `1h` or blank (Claude homes only), a digits-only optional `DISCORD_TASK_CHANNEL_ID`, a local `HH:MM` `MEMORY_REVIEW_TIME`, and a positive `MEMORY_REVIEW_MAX_CHARS`. For `claude` homes it refuses a working folder (`PROJECT_DIRECTORY`, or the folder that holds the runtime home when it is unset) that is or contains the runtime home ([Claude](#claude)). For `anthropic-api` homes it also requires `ANTHROPIC_API_KEY` and checks that `ANTHROPIC_API_EFFORT` is `low`, `medium`, `high`, `xhigh`, `max`, or blank. On other homes, a non-blank `ANTHROPIC_API_KEY`, `ANTHROPIC_API_MODEL`, or `ANTHROPIC_API_EFFORT` prints a warning and validation still passes ([Anthropic API](#anthropic-api)). For `openai-compatible` homes it checks that `OPENAI_COMPATIBLE_BASE_URL` is blank or a valid `https:` URL, or an `http:` URL on loopback; requires `OPENAI_COMPATIBLE_MODEL`; requires `OPENAI_COMPATIBLE_API_KEY` unless the base URL is loopback; and checks that `OPENAI_COMPATIBLE_REASONING_EFFORT` is `low`, `medium`, `high`, or blank and `OPENAI_COMPATIBLE_MAX_TOKENS` is a positive integer or blank. On other homes, a non-blank `OPENAI_COMPATIBLE_*` setting prints a warning and validation still passes ([OpenAI-compatible API](#openai-compatible-api)). It does not contact Discord, any agent CLI, the Anthropic API, or an OpenAI-compatible endpoint.

### Agent profile

The runtime-home profile `agent.md` is provider-neutral Markdown with no
frontmatter. It holds only what you write. It must start with
`# Agent Profile` and have a non-empty `## Identity` section. The template also
has `## Mission`, `## Style`, and `## Rules`; these and any other `##` sections
are optional:

```markdown
# Agent Profile

## Identity

You are Robin, a local coding agent for this project.

## Mission

Help the owner with work in the configured project. Stay within the requested scope.

## Style

Be clear, concise, and useful.

## Rules

- Plan before complex work.
```

inoai composes each Turn's instructions in this order: `agent.md`, an
`## inoai Safety` section, `## Enabled Skills` only when at least one skill is
enabled ([Skills](#skills)), and the Equipped Role ([Roles](#roles)). Do not
write safety or skill sections yourself. Files in the older six-section format
stay valid. inoai ignores their `## Enabled Skills` section, and
`profile validate` prints a warning about it; delete that section to silence
the warning. inoai never rewrites `agent.md`.

Validate it without starting the app or contacting a provider:

```bash
npm start -- profile validate --connect-dir .robin-xai-test
```

inoai reads and validates `agent.md` at the start of each new Turn. A valid
edit applies to the next Turn without a restart. An active Turn keeps the
profile snapshot that it started with. Invalid profiles fail closed before
runtime work starts.

### Skills

Skills are managed per Agent Instance by the owner. The public CLI uses
`--agent <name>` and resolves it to `inoai-connect-<name>` in the deployment
folder, or to an existing `.inoai-connect-<name>`. Acquisition does not enable a package. The owner must review the
manifest and run a separate approval command.
See the [skill-management phase plan](docs/archived/skill-management-phase-plan.md) and
[ADR 0023](docs/adr/0023-skill-acquisition-and-approval.md) for the workflow
boundary and approval rules.

```bash
# Add one skill from a skills.sh page. --skill is required for selection.
npm start -- skills add https://skills.sh/<owner>/<repo>/<skill-id> --skill <skill-id> --agent robin
# Add one skill from an upstream repository.
npm start -- skills add https://github.com/<owner>/<repo> --skill <skill-id> --agent robin
# Add one skill from a local custom repository or package tree.
npm start -- skills add ../anyhow-skills --skill <skill-id> --agent robin
npm start -- skills list --agent robin
npm start -- skills enable <skill-id> --agent robin
npm start -- skills update <skill-id> --agent robin
npm start -- skills disable <skill-id> --agent robin
npm start -- skills remove <skill-id> --agent robin --yes
```

The source must contain `SKILL.md`. A source with multiple skills must include
the required `--skill <skill-id>` selection. A package without `skill.yaml`
gets a generated manifest with version `0.0.0`, all capabilities set to
`none`, and non-secret source provenance (`locator`, `skill`, and `revision`).
An existing valid manifest keeps its identity, version, and capabilities; inoai
updates only its provenance block. Invalid manifests, symlinks, and unsupported
package entries fail before the selected runtime home changes.

The package is copied into the runtime home's `skills/` directory and hashed.
`skills-enabled.json` records the package ID, version, full hash, capability
snapshot, approver, and approval time. `enable` creates that approval; a
changed source, manifest, or package hash is not enabled until it is approved
again. `update` repeats the remembered source, swaps the replacement only
after staging and validation, and revokes the old approval. A failed update
keeps the old package and approval. `disable` removes approval but keeps the
package. `remove` requires the package to be disabled and `--yes`, then removes
the package.

These are local owner operations for one runtime home. Discord turns and the
Agent Runtime cannot install, enable, update, disable, or remove skills.
Credentials never enter manifests or provenance. Provider
sandbox, network, and approval policy remain authoritative; inoai does not
spawn skill scripts or pass runtime-home credentials as script input.

For a legacy or test home, use `--connect-dir` instead of `--agent`; do not
pass both. The explicit package command remains available for a pre-staged
legacy/test package:

```bash
npm start -- skills install --package-dir ./<skill-directory> --connect-dir .robin-xai-test
npm start -- skills list --connect-dir .robin-xai-test
npm run validate -- --connect-dir .robin-xai-test
cp .env.sample .robin-xai-test/.env
npm run validate -- --connect-dir .robin-xai-test
npm start -- --connect-dir .robin-xai-test
```

### Claude

inoai runs the owner's installed `claude -p` headlessly for each Turn ([ADR 0008](docs/adr/0008-drive-claude-through-headless-cli.md)). Install Claude Code and sign in with your Claude subscription (`claude`, then `/login`), then:

```bash
npm run validate -- --connect-dir inoai-connect-claude
cp .env.sample inoai-connect-claude/.env
# Edit inoai-connect-claude/.env: set AGENT_PROVIDER=claude, PROJECT_DIRECTORY, and your local Discord values.
npm run validate -- --connect-dir inoai-connect-claude
npm start -- --connect-dir inoai-connect-claude
```

On a Claude home, set `PROJECT_DIRECTORY` to the absolute path of your project folder. That folder must not be the runtime home and must not contain it. The default, the folder that holds the runtime home, always contains it, so `npm run validate` and `npm start` refuse a Claude home without `PROJECT_DIRECTORY` (see "`.env` exposure on Claude homes" in [Anthropic API](#anthropic-api)).

`CLAUDE_MODEL` is optional. Leave it blank for the CLI default, or set a model name or alias such as `sonnet`. It must start with a letter or digit and contain only letters, digits, and `. _ : - [ ]`. Other runtimes ignore it.

`CLAUDE_ALLOWED_TOOLS` is optional and off by default. inoai runs the Claude CLI with `--permission-prompts none`, so any tool that would need a permission prompt is denied. Set this to a comma-separated list of Claude tool names to let chat Turns and Task runs use those tools, for example `CLAUDE_ALLOWED_TOOLS=WebFetch,WebSearch,mcp__plugin_context-mode_context-mode__ctx_fetch_and_index`. inoai passes the list to the CLI as one `--allowedTools=` argument. Every listed tool then runs without a prompt, so list only tools you trust the agent to use unattended. The setting is per runtime home: it lives in that home's `.env` and affects no other home. It never changes global Claude configuration, settings, plugins, hooks, or MCP servers. Memory Review and the startup concurrency probe stay tool-free and never receive the list. Each entry must be a plain tool name that starts with a letter and contains only letters, digits, `_`, and `-`; empty entries and tool rules such as `Bash(git status:*)` are rejected. A non-blank value with any `AGENT_PROVIDER` other than `claude` fails validation. Leave it blank or unset to keep the CLI arguments unchanged.

`CLAUDE_PROMPT_CACHE_TTL` is optional and off by default. The Claude CLI caches the prompt for 5 minutes. When the next Discord message arrives later than that, the CLI writes the whole resumed conversation to the cache again. Set `CLAUDE_PROMPT_CACHE_TTL=1h` to keep the cache for 1 hour. inoai then adds `ENABLE_PROMPT_CACHING_1H=1` to the environment of the Claude processes it starts for chat Turns and Task runs only. Memory Review and the startup concurrency probe keep the 5-minute default. A 1-hour cache write costs more than a 5-minute one, so it pays off only when replies often come 5 to 60 minutes apart; compare the token usage before and after. The setting is per runtime home and never changes global Claude configuration. inoai does not remove cache settings that your shell already exports, such as `ENABLE_PROMPT_CACHING_1H`, `FORCE_PROMPT_CACHING_5M`, or `DISABLE_PROMPT_CACHING`; they still reach every Claude process. Any value other than `1h` or blank fails validation, and so does a non-blank value with any `AGENT_PROVIDER` other than `claude`.

**Credential guard.** inoai accepts only the interactive Claude subscription login. At `npm start` it asks the CLI which credential it will use (`claude auth status`) and refuses to start, naming the source, if any of these would take over:

- an API key, such as `ANTHROPIC_API_KEY` or a Console key;
- an auth token or Anthropic profile, such as `ANTHROPIC_AUTH_TOKEN` or a token in Claude settings;
- `CLAUDE_CODE_OAUTH_TOKEN` in the environment;
- an `apiKeyHelper`;
- a cloud provider or gateway.

Each Turn checks again, and a non-subscription credential fails the Turn with a notice to run `claude /login`. inoai never reads credential files or edits your shell, settings, or credentials. To fix a refusal, unset the variable or remove the setting, run `claude /login` if needed, and restart.

**Subscription login policy.** Anthropic's [Agent SDK documentation](https://code.claude.com/docs/en/agent-sdk/overview) says that, unless previously approved, third-party developers may not offer claude.ai login or rate limits for their products. inoai offers no login: each owner runs it on their own machine against their own locally signed-in CLI, and inoai never handles a Claude credential.

### OpenCode

inoai runs the owner's installed `opencode run --format json --standalone` for each Turn and uses whatever provider and model OpenCode is configured with ([ADR 0009](docs/adr/0009-opencode-uses-its-configured-provider.md)). `opencode` must be on the PATH of the shell that runs `npm start`; the default installer puts it in `~/.opencode/bin`, which a non-interactive shell may not include.

```bash
npm run validate -- --connect-dir inoai-connect-opencode
cp .env.sample inoai-connect-opencode/.env
# Edit inoai-connect-opencode/.env: set AGENT_PROVIDER=opencode and your local Discord values.
npm run validate -- --connect-dir inoai-connect-opencode
npm start -- --connect-dir inoai-connect-opencode
```

At `npm start`, inoai runs `opencode --version` and refuses to start with `OpenCode CLI is unavailable` if it cannot run.

- Each Turn is a standalone `opencode run` in the deployment folder. The first Turn creates the OpenCode session and later Turns resume it with `--session`; these sessions appear in OpenCode's own session list for the deployment folder.
- OpenCode (2.0.22) ignores the `instructions` config setting, so `agent.md` is sent as a delimited block at the start of every Turn's prompt.
- inoai never edits OpenCode configuration.

**Data and billing.** inoai passes no model or provider and adds no credential guard.

- With the free OpenCode Zen default, nobody is billed, but Discord prompts and project context are sent to opencode.ai.
- A provider or API key you later configure in OpenCode is used and billed as configured.
- The free tier allows use only "from within OpenCode". inoai works today because it runs the stock CLI; a future OpenCode change could refuse these runs, which shows up as the OpenCode authentication notice.

**Permissive defaults.** OpenCode's built-in rules allow shell commands and file edits, and only a few actions ask (such as file tools outside the project or reading `.env` files). With default settings a Discord message can make OpenCode run commands and change files in the deployment folder; only the asking cases are rejected. inoai keeps your configured policy and never passes `--auto`, `--yolo`, or `--dangerously-skip-permissions`. For Codex-like behavior, set shell and edit to `ask` in your own OpenCode configuration.

### Antigravity

inoai runs the owner's installed Antigravity CLI, `agy`, in headless mode for each Turn, on the Google account `agy` is signed in with ([ADR 0034](docs/adr/0034-antigravity-runtime.md)). It uses no API key. `agy` must be on the PATH of the shell that runs `npm start`.

```bash
npm run validate -- --connect-dir inoai-connect-agy
cp .env.sample inoai-connect-agy/.env
# Edit inoai-connect-agy/.env: set AGENT_PROVIDER=antigravity, PROJECT_DIRECTORY, and your local Discord values.
npm run validate -- --connect-dir inoai-connect-agy
npm start -- --connect-dir inoai-connect-agy
```

`PROJECT_DIRECTORY` must be a folder that is not, and does not contain, the runtime home. Otherwise validate and startup refuse, as on Claude homes, because `agy` could read the home's `.env`.

At `npm start`, inoai checks that `agy --version` runs and that `agy login --status` reports a sign-in, and, when `ANTIGRAVITY_MODEL` is set, that `agy models` lists it. It never reads `agy` settings or credential files.

Optional settings:

- `ANTIGRAVITY_MODEL`: a model ID from `agy models`. Blank uses your `agy` default.
- `ANTIGRAVITY_EFFORT`: `none`, `low`, `medium`, `high`, `xhigh`, or `max`. Blank uses your `agy` default.
- `ANTIGRAVITY_MODE`: `accept-edits` or `auto`, for chat Turns only (see below). Blank is the safe default.

Other providers refuse these settings.

**What the agent may do.** Run headless, `agy` approves workspace writes and "safe" shell commands on its own, so inoai passes session-only `--settings` on every run. `agy` never saves them, and inoai never edits your `agy` settings.

- Chat Turns can read files. File writes, shell commands, web requests, and MCP tools are refused through ask rules, even where your own `agy` allow rules permit them (live-checked for file writes and shell commands). Discord then shows the Antigravity denial notice. Because `agy` ends a headless turn as soon as it refuses a tool, such a Turn has no answer: Discord shows "Antigravity stopped because a tool it tried is not allowed here; nothing was run." Rephrase the request, or opt in per home with `ANTIGRAVITY_MODE`. Skill scripts need the shell, so they also end the Turn unless `ANTIGRAVITY_MODE=auto`. `accept-edits` allows file writes in the project. `auto` uses `agy`'s own auto mode, which runs workspace edits and commands it judges safe without asking.
- Task Runs can read files and write only inside their result folder. They cannot write in the project, run shell commands, or use MCP, web, or browser tools, whatever `ANTIGRAVITY_MODE` says. A Task Run that tries a refused tool ends with no answer and fails. Two limits remain. In `auto` mode, which is the headless base mode, `agy` treats the system temporary folder as writable. And the `agy` docs do not say whether inoai's session rules add to your global `agy` rules or replace them for the run; if they add, your global `write_file` allow rules can widen where a Task Run may write.
- Every run is denied the home's `.env`.
- `connections.json` is ignored with a startup warning. `agy` keeps using its own MCP config: it has no per-run way to add servers ([ADR 0035](docs/adr/0035-connections-on-api-and-antigravity.md)).

**Sessions and history.** The first Turn creates an `agy` conversation, and later Turns resume it with `--conversation`. `agent.md` and the Equipped Role are sent before every prompt, because `agy` has no system-prompt setting. `agy` also reads `AGENTS.md` or `GEMINI.md` in the project folder and your global `~/.gemini/GEMINI.md`. Every Turn and every daily Memory Review is saved in your `agy` conversation history. Headless conversations are hidden from Remote Control lists. A Memory Review runs in a temporary folder with every tool denied. Antigravity homes keep global FIFO; there is no cross-session concurrency.

**Live check.** `INOAI_LIVE_AGY=1 node --test dist/inoai/test/agent-runtime/antigravity-live.test.js` runs the opt-in live test against your signed-in `agy` after `npm run build`. It uses real Antigravity quota (about ten calls) and creates its folders under `demo-test/`, then removes them.

### Anthropic API

The `anthropic-api` provider calls the Anthropic Messages API directly with an Anthropic Console API key ([ADR 0030](docs/adr/0030-anthropic-api-runtime.md)). It needs no agent CLI. It is a separate provider: the Claude CLI and Codex runtimes never use an API key, and the Claude credential guard above still refuses one.

The headless CLIs stay the default. `anthropic-api` is off unless you turn it on for a runtime home: set `AGENT_PROVIDER=anthropic-api` and `ANTHROPIC_API_KEY` in that home's `.env`, or choose `anthropic-api` in `inoai setup`. Other homes are not affected.

```bash
npm run validate -- --connect-dir inoai-connect-api
cp .env.sample inoai-connect-api/.env
# Edit inoai-connect-api/.env: set AGENT_PROVIDER=anthropic-api, ANTHROPIC_API_KEY, and your local Discord values.
npm run validate -- --connect-dir inoai-connect-api
npm start -- --connect-dir inoai-connect-api
```

`inoai setup` also offers `anthropic-api` ([Standalone macOS CLI](#standalone-macos-cli)).

**Settings.** inoai reads them only from the runtime home's `.env`, never from your shell:

- `ANTHROPIC_API_KEY` is required. Keep it only in that `.env`. inoai never writes it to SQLite, logs, Discord, or UI data, and no error message quotes it.
- `ANTHROPIC_API_MODEL` is optional. Blank uses `claude-opus-5-5`. Any model ID is accepted if the startup check passes.
- `ANTHROPIC_API_EFFORT` is optional: `low`, `medium`, `high`, `xhigh`, or `max`. Blank uses the model's own default (`medium` on Opus 5.5).

**Startup.** Before Discord connects, inoai:

- refuses to start when `ANTHROPIC_CUSTOM_HEADERS` is set in its process environment. Unset it in the shell or LaunchAgent that starts inoai.
- sends every request to `https://api.anthropic.com` with the configured key. `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_LOG`, and `ANTHROPIC_OPEN_TELEMETRY*` in your environment change nothing.
- looks up the model (no tokens are spent). Startup stops with a fixed message, such as `Anthropic API model check failed: ANTHROPIC_API_KEY was rejected` or `Anthropic API model check failed: ANTHROPIC_API_MODEL is not a known model`, when the key is rejected, the model is unknown, or the model does not support adaptive thinking, web search, or the configured effort.

The home runs different threads in parallel without a concurrency probe. Turns in one thread stay FIFO. After an uncertain or timed-out Turn, the home falls back to one global FIFO queue, as for the other providers.

**Data and billing.** Prompts, conversation history, Memory sections, `SKILL.md` text, and web results go to Anthropic. They are billed to the Console organization that owns the key. Web search is also billed per search. inoai records input, cached, and output tokens for each Turn, but no dollar cost.

**Web tools and limits.** The model can use only Anthropic-hosted web search and web fetch. It has no local tools: it cannot read or change files, run commands, or use MCP servers or skill scripts, and there are no approval cards. Per request, it may run at most 5 searches and 5 fetches, and each fetched page is cut to 20,000 tokens. A long tool loop that pauses is continued at most 5 times per Turn. Each reply may use up to the model's output limit, capped at 64,000 tokens.

**Sources.** When an answer cites web search results, inoai appends a `Sources:` list of up to 5 unique titles and URLs. Pages read with web fetch are not listed.

**History.** inoai stores each thread's API history in the runtime home's SQLite file (`agent_history_sessions` and `agent_history`) and resends it on every Turn, so a thread continues after a restart. The UI does not show it.

- A thread keeps the `agent.md` and enabled-skill index it started with. When you change either, the next Turn sends the new instructions as a system message, and the thread continues.
- Model limitation: Claude Sonnet 5 does not accept these mid-conversation system messages. With that model, an `agent.md` or skill change makes every later Turn in an existing thread fail until you run `/inoai reset`. The default `claude-opus-5-5` accepts them.
- Each stored message holds the full prompt of its Turn, including the Memory section. Later Turns resend it, also after that Memory is deleted.
- There is no compaction. A thread too long for the model fails with the notice below; use `/inoai reset` to start a new session. Old history stays in SQLite and is never resent.
- If inoai stops after it stores a Turn's history but before it posts the answer, that answer stays in history although you never saw it. The Message is marked failed or uncertain as usual.

**Fixed notices.** These replies are fixed text and never quote an API error:

| Case | Notice |
| --- | --- |
| The model declined, also after fallbacks | The model declined this request, so this reply was not saved to the conversation. You can rephrase it and try again. |
| The reply hit the output limit (`max_tokens`) | The reply was too long to finish, so it was not saved to the conversation. Ask for a shorter answer or split the request. |
| The thread is too long for the model (`context_exhausted`) | This thread's Anthropic API conversation is too long for the model. Use /inoai reset to start a new session. |
| A saved history row cannot be read (`history_unreadable`) | This thread's saved Anthropic API conversation could not be read. Use /inoai reset to start a new session. |
| A connection the thread uses was removed from `connections.json` (`connections_changed`) | This thread's connections changed in connections.json. Use /inoai reset to start a new session with the current connections. |
| The key was rejected (401 or 403) | The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in the runtime home's .env, restart inoai, then send a fresh request. |
| Rate limit (429) or billing error | Anthropic API usage is unavailable. Check your account locally, then send a fresh request. |

The refusal and `max_tokens` replies write no history, so the thread continues as if the request had not been sent. A low-credit error that the API reports as a plain 400 shows the generic "turn ended without a confirmed answer" notice instead of the usage notice. Connection errors and server errors before the reply starts are retried, as for the other providers. A Turn with no stream event for 300 seconds times out; a long silent thinking phase at a high effort could trip this.

**Task runs and skills.** Task runs are text-only: the prompt tells the model that it cannot create files, and inoai writes its reply to `result.md`. A refusal or `max_tokens` notice becomes that run's `result.md`, and the run counts as completed. A selected skill adds its `SKILL.md` text to the prompt, but its scripts are not prepared or run.

**Memory Review.** These homes review ([Daily Memory Review](#daily-memory-review)).

**Settings on other homes.** A Codex, Claude, or OpenCode home ignores `ANTHROPIC_API_KEY`, `ANTHROPIC_API_MODEL`, and `ANTHROPIC_API_EFFORT`. `npm run validate` and startup print one warning per setting that is set, for example `Warning: ANTHROPIC_API_KEY is ignored because AGENT_PROVIDER is not anthropic-api`. The warning never shows the value, and the home starts normally. inoai never copies `.env` into the environment, so the key never reaches the Claude CLI. Remove the line to silence the warning.

**`.env` exposure on Claude homes.** A Claude home runs the CLI in `PROJECT_DIRECTORY`, or, when that is unset, in the folder that holds the runtime home. If the working folder contained the runtime home, the Claude CLI's read tools could read its `.env`. So `npm run validate` and startup refuse a Claude home whose working folder is the runtime home or contains it. They compare real paths, so a symlink to the runtime home's folder is refused too. Startup refuses before it takes the Runtime Home Lock or logs in to Discord. The message is `PROJECT_DIRECTORY must be a folder that does not contain the runtime home on a claude home; set it in .env to your project folder`, and it shows no path or `.env` value. To fix it, set `PROJECT_DIRECTORY` in the home's `.env` to your project folder. A `PROJECT_DIRECTORY` that does not exist is not checked here; the Claude CLI then fails when a Turn starts. Other providers are not checked. Keep API keys out of Claude homes anyway.

### OpenAI-compatible API

The `openai-compatible` provider runs inoai's own agent loop against any OpenAI-compatible `/chat/completions` endpoint ([ADR 0033](docs/adr/0033-openai-compatible-runtime.md)). NVIDIA NIM is the default. It needs no agent CLI and no SDK. The model can read the project folder. A write, edit, or shell command runs only after you click **Approve** on a Discord card. It is a separate provider: the Codex and Claude CLI runtimes never use an API key, and the Claude credential guard still refuses one.

The headless CLIs stay the default. `openai-compatible` is off unless you turn it on for a runtime home: set `AGENT_PROVIDER=openai-compatible` and the settings below in that home's `.env`, or choose `openai-compatible` in `inoai setup`. Other homes are not affected.

**NVIDIA NIM setup.** Create an API key in your NVIDIA account at `build.nvidia.com`, and pick a model ID from its catalog, for example `moonshotai/kimi-k3.1-pro`. Then:

```bash
npm run validate -- --connect-dir inoai-connect-nim
cp .env.sample inoai-connect-nim/.env
# Edit inoai-connect-nim/.env: set AGENT_PROVIDER=openai-compatible,
# OPENAI_COMPATIBLE_API_KEY, OPENAI_COMPATIBLE_MODEL, and your local Discord values.
# Leave OPENAI_COMPATIBLE_BASE_URL blank for NIM.
npm run validate -- --connect-dir inoai-connect-nim
npm start -- --connect-dir inoai-connect-nim
```

For another endpoint, such as a local server, set `OPENAI_COMPATIBLE_BASE_URL` to its base URL, for example `http://127.0.0.1:8000/v1`. inoai appends `/chat/completions` and `/models` to it.

`inoai setup` also offers `openai-compatible` ([Standalone macOS CLI](#standalone-macos-cli)).

**Settings.** inoai reads them only from the runtime home's `.env`, never from your shell:

| Setting | Required | Default | Rule |
| --- | --- | --- | --- |
| `OPENAI_COMPATIBLE_BASE_URL` | No | `https://integrate.api.nvidia.com/v1` | An `https:` URL, or an `http:` URL on `127.0.0.1`, `localhost`, or `[::1]`. No credentials, query string, or fragment. |
| `OPENAI_COMPATIBLE_API_KEY` | Yes, unless the base URL is loopback | none | Sent as `Authorization: Bearer <key>`. Keep it only in that `.env`. |
| `OPENAI_COMPATIBLE_MODEL` | Yes | none | Any model ID that the endpoint lists in `GET /models`. |
| `OPENAI_COMPATIBLE_REASONING_EFFORT` | No | not sent | `low`, `medium`, or `high`. Sent as `reasoning_effort`. |
| `OPENAI_COMPATIBLE_MAX_TOKENS` | No | `16384` | A positive integer. Sent as `max_tokens`. |

- The effective base URL is the URL-parser-normalized form, without a trailing `/`. For example, `http://127.1:8000/v1` becomes `http://127.0.0.1:8000/v1` and counts as loopback.
- inoai's own configuration handling never writes the key to SQLite, logs, Discord, UI data, or the shell environment, and no inoai error message quotes it. Tool output is different; see **Secrets in SQLite** below.
- inoai never follows a redirect, so the key is sent only to the configured host.

**Startup.** Before Discord connects, inoai sends `GET <base URL>/models` with a 30-second timeout. No tokens are spent. Startup stops with one of these fixed messages:

- `OpenAI-compatible model check failed: OPENAI_COMPATIBLE_API_KEY was rejected` (401 or 403);
- `OpenAI-compatible model check failed: the endpoint does not list OPENAI_COMPATIBLE_MODEL`;
- `OpenAI-compatible model check failed: the endpoint could not be reached at OPENAI_COMPATIBLE_BASE_URL` (a network error, a redirect, or any other status).

This provider needs the SQLite store. With the PostgreSQL store, startup fails with `The openai-compatible provider needs the SQLite agent history store`.

The home runs different threads in parallel without a concurrency probe. Turns in one thread stay FIFO. After an uncertain or timed-out Turn, the home falls back to one global FIFO queue, as for the other providers.

**Tools.** The model gets six tools. The working folder is `PROJECT_DIRECTORY`, or, when that is unset, the folder that holds the runtime home.

| Tool | What it does | Chat Turn | Task Run |
| --- | --- | --- | --- |
| `read_file` | Reads a text file. At most 2,000 lines and 64 KB per call; `offset` and `limit` select lines. Files over 8 MB are refused. | Runs | Runs |
| `list_dir` | Lists a folder. Folders end with `/`, symbolic links with `@`. At most 500 entries. | Runs | Runs |
| `search_files` | Finds text or a JavaScript regular expression, optionally under a path and a glob. At most 200 matches; each shown line is cut at 500 characters. Skips binary files and files over 1 MB. | Runs | Runs |
| `write_file` | Creates or replaces a whole file. Creates missing parent folders. | Card | Result folder only |
| `edit_file` | Replaces one exact text match. `old_string` must match exactly once. | Card | Result folder only |
| `run_shell` | Runs one command with `/bin/sh -c` in the working folder. | Card | Refused |

- **Folder rule.** Every path must resolve, after symlinks, inside the working folder. Anything else is refused.
- **Protected paths.** The file tools refuse, also for reads: any `inoai-connect*`, `.inoai-connect*`, or `.robin-*` folder, the current runtime home, any file named `.env` or `.env.*`, and anything under `.git`. `list_dir` and `search_files` skip them. So the file tools cannot read skill files, Task results of earlier runs, or any `.env`. An approved shell command can; see **Shell**.
- **Masking.** Before a tool result reaches the model, inoai replaces value-shaped secrets with `[redacted]`: `Bearer` tokens, `sk-…` and `gh[opurs]_…` keys, provider keys (NIM `nvapi-…`, Google `AIza…`, Slack `xox[abprs]-…`, AWS `AKIA…` and `ASIA…`, and GitHub `github_pat_…`), JWT-shaped tokens, and private key blocks. Other secrets, such as `password = hunter2`, are not masked.
- **Refusals.** A refused call returns a short fixed text to the model, such as `Refused: path is protected.` The model can then try another way.

**Shell.** `run_shell` gets only `PATH`, `HOME`, `LANG`, `TMPDIR`, and `TERM=dumb` in its environment, and no stdin. It times out after 120 seconds; inoai then stops its whole process group. Output is capped at 32 KB. A command that mentions `.env`, `inoai-connect` (with or without a leading dot), `.robin-`, `.git/`, or the runtime home's path is refused with no card. This rule is a guard against obvious mistakes, not a sandbox: a command such as `cat ../.inoai*/.e*` passes it.

**The shell is not sandboxed.** An approved command runs with your full user permissions. It can read, change, or send anything you can, also outside the project folder. Approve only a command you would run yourself. A background process that the command starts, such as `server &`, keeps running after the command returns, even after inoai stops.

**Approval cards.** In a chat Turn, each write, edit, and shell command posts an owner-only card in the thread:

- A shell card shows the exact command and working folder, plus "Runs with your full user permissions; not sandboxed. Background processes keep running after it returns."
- A write card shows the path and a full unified diff. For a new file, every line shows as added. An edit card shows the path and the replacement diff.
- **Approve** runs that exact action once. **Reject** declines it. The card expires after 15 minutes.
- Before a write runs, inoai checks that the file did not change after the preview. If it did, the write is refused with `Refused: the file changed after the preview.`
- A preview is refused with no card when the card would be over 1,900 characters, holds a control, format, or invisible character, a braille blank (U+2800), an overlay combining mark such as U+0336, three or more combining marks in a row, or three backticks in a row, or contains a value-shaped secret or a command credential. Emoji with U+FE0F, such as ❤️ and keycaps, are refused because U+FE0F is default-ignorable. The model is told to make smaller edits or a simpler command.
- One card is open at a time per Turn. After a Reject, an expiry, or a failed approval, the other write, edit, and shell calls of the same model response are refused with no card. Reads still run.
- When a Turn with a refused, rejected, or expired action still answers, inoai posts one note after the answer: `Some tool actions were not run (refused, rejected, or expired). The answer was written without them.`
- SQLite stores only the fixed summary `Local tool approval (preview shown only in Discord)` and the outcome.
- `/inoai cancel` or `/inoai reset` closes an open card. A later click, or a click that races the close, answers "This approval request is no longer available."
- When inoai stops, an open card stays open. The next start marks it failed and edits it to `A saved approval could not be resumed after restart. This card cannot approve anything. Please make a fresh request.`
- During shutdown, a chat Turn whose approval was refused may make one more model request before it is cancelled.

**Waits while a card is open.** A card holds its own thread only. Two things still wait:

- A due Task waits until the open card resolves before it runs.
- A live maintenance command, such as `allowlist:add`, `memory add`, `memory list`, or `role equip`, fails with `Maintenance database unavailable: runtime startup recovery is required` while a chat Turn, a Task Run, or a Memory Review is processing, or a card is open. Run it again after that work ends.

The 30-minute Turn limit bounds both waits.

**Task Runs.** A Task Run can read the project folder and its own result folder (`results/<task-id>/<run-id>/`). It can write and edit files only inside that result folder, with no card. A symlink there and `result.md` are refused, because inoai writes `result.md`. Shell commands and writes elsewhere are refused, and Task Runs post no denial note. A stop notice (below) becomes the run's `result.md`, and the run counts as completed.

**Skills.** A selected skill adds its `SKILL.md` text to the prompt. Its scripts are not prepared or run. Skill folders are inside the protected runtime home, so the file tools cannot open a skill's bundled files.

**Data flow and billing.** Prompts, conversation history, Memory sections, `SKILL.md` text, the contents of every file the model reads, search results, and shell output go to the configured endpoint. The endpoint's account is billed or rate-limited for every request. With NIM, that is your NVIDIA account. A Turn with tool rounds makes one request per round. inoai records input, cached, output, and reasoning tokens for each Turn, but no dollar cost.

**History.** inoai stores each thread's history in the runtime home's SQLite file (`agent_history_sessions` and `agent_history`) and resends it on every Turn, so a thread continues after a restart. The UI does not show it.

- Every request starts with the current `agent.md`, Equipped Role, and skill index, so an edit applies from the next request.
- **Secrets in SQLite.** History stores tool arguments verbatim: approved commands, paths, and full write contents. It stores tool results as the model saw them, with only value-shaped secrets masked. Protect the SQLite file like the project folder. inoai's own configuration handling never stores the key. NIM `nvapi-…` keys and the other key shapes listed under **Masking** are masked. When an approved command or a file read prints a secret in another shape, the output is stored verbatim in `agent_history` and sent to the endpoint.
- There is no compaction. A thread too long for the model fails with the notice below; use `/inoai reset` to start a new session. Old history stays in SQLite and is never resent.
- If inoai stops after it stores a Turn's history but before it posts the answer, that answer stays in history although you never saw it.
- `openDatabase` runs approval recovery. To inspect the SQLite file of a live or stopped home without changing it, open it read-only, for example `sqlite3 -readonly`.

**Limits.**

- At most 25 model requests per Turn, and at most 30 minutes per Turn, including card waits. A request with no stream data for 300 seconds times out; the timer pauses while a tool runs or a card waits.
- A Turn that already ran a tool is never retried. An approved write or command may have run before a Turn fails or inoai stops. The change stays.
- An approved write replaces the file with a new one. ACLs, extended attributes, and the file owner are not kept; the mode is kept. Read-only, setuid, and setgid files cannot be changed through `write_file` or `edit_file`. `write_file` and `edit_file` refuse existing files over 1 MB.
- A regular expression is tested only on the first 4 KB of each line, so `$` matches at that cut. All files in one search share one 2-second time budget. A glob is limited to 256 characters.
- Search runs on masked text, so it does not find a masked secret value. A masked private key block reads as `[redacted]` followed by blank lines. A JWT directly after `-` is not masked. A secret over 16 KB is masked only on its first 16 KB. Key shapes not listed under **Masking** are not masked.
- Text input only: no images or attachments. No web tools, MCP tools, or `connections.json` (it prints the usual warning).
- Tool quality differs by model. A server or model that rejects `tools`, `tool_choice`, `stream_options`, `reasoning_effort`, or `max_tokens` fails every Turn with the request-rejected notice.

**Fixed notices.** These replies are fixed text and never quote an endpoint error:

| Case | Notice |
| --- | --- |
| 25 requests reached | The turn used too many tool steps and stopped before a final answer. Ask again with a narrower request. |
| 30 minutes reached | The turn reached its time limit and stopped before a final answer. Ask again with a narrower request. |
| The reply hit `max_tokens` (`length`) | The reply was too long to finish. Ask for a shorter answer or split the request. |
| The model declined (`content_filter`) | The model declined this request. You can rephrase it and try again. |
| The key was rejected (401 or 403) | The OpenAI-compatible endpoint rejected the API key. Check OPENAI_COMPATIBLE_API_KEY in the runtime home's .env, restart inoai, then send a fresh request. |
| Rate limit (429) | OpenAI-compatible API usage is unavailable. Check your account locally, then send a fresh request. |
| The thread is too long for the model (`context_exhausted`) | This thread's OpenAI-compatible API conversation is too long for the model. Use /inoai reset to start a new session. If OPENAI_COMPATIBLE_MAX_TOKENS is larger than the model's context, lower it. |
| A saved history row cannot be read or fails the shape check (`history_unreadable`) | This thread's saved OpenAI-compatible API conversation could not be read. Use /inoai reset to start a new session. |
| Another 4xx before the reply starts | The endpoint rejected the request. Check OPENAI_COMPATIBLE_MODEL and the other OPENAI_COMPATIBLE_* settings. |

When a stop notice follows one or more tool rounds, it ends with "Files or commands may already have changed." The thread then keeps what ran. Connection errors and server errors before the reply starts, with no tool run, are retried, as for the other providers.

**Memory Review.** These homes review ([Daily Memory Review](#daily-memory-review)).

**Settings on other homes.** A Codex, Claude, OpenCode, or `anthropic-api` home ignores the `OPENAI_COMPATIBLE_*` settings. `npm run validate` and startup print one warning per setting that is set, for example `Warning: OPENAI_COMPATIBLE_API_KEY is ignored because AGENT_PROVIDER is not openai-compatible`. The warning never shows the value, and the home starts normally. Remove the line to silence the warning.

**Live check.** The owner runs this once against NIM, with approval. Use a disposable project folder as `PROJECT_DIRECTORY`, and a private test channel.

1. Start a home with `OPENAI_COMPATIBLE_MODEL=moonshotai/kimi-k3.1-pro` and a NIM key. Expect startup to pass the model check.
2. **Chat.** In a new thread, ask a short question. Expect an answer.
3. **Read.** Ask "Read README.md and summarize it." Expect a summary with no card.
4. **Multi-round.** Ask "List the files in the project folder, then read the largest Markdown file and quote its first heading." Expect an answer that used more than one tool round.
5. **Approved edit.** Ask for a one-line change in a file. Expect a card with the path and diff. Click **Approve**. Expect the file to hold the change.
6. **Rejected edit.** Ask for another change. Click **Reject**. Expect the file unchanged, an answer, and the denial note.
7. **Shell.** Ask "Run `ls -la` in the project folder." Expect a card with the command, the working folder, and the not-sandboxed line. Click **Approve**. Expect an answer based on the output.
8. **Role.** In the same thread, equip a role with `/inoai role equip id:<id>`, then ask a question. Expect an answer that follows the role.
9. **Task Run.** Create a one-time Task, such as "Write notes.md with three facts about this project", and run it with `/inoai task run`. Expect `notes.md` and `result.md` in its result folder, and no card.
10. **Records.** Open the SQLite file read-only. Expect `SELECT summary, state FROM approvals ORDER BY id;` to show only `Local tool approval (preview shown only in Discord)` with `approved` and `rejected` outcomes.

## Common Commands

| Command | Purpose |
|---|---|
| `npm run validate` | Create the runtime home if needed and validate its `.env` offline. |
| `npm start -- profile validate --connect-dir <home>` | Validate a runtime-home `agent.md` without starting Discord. |
| `npm start` | Start the core for the default runtime home. |
| `npm start -- --connect-dir <home>` | Start a named runtime home. `npm run validate`, `ui`, `memory`, and `role` accept the same option. |
| `npm start -- heartbeat --connect-dir .robin-xai-test` | Run the optional supervisor in the foreground with one inoai child. |
| `npm start -- heartbeat launchagent render --connect-dir .robin-xai-test` | Print the optional macOS LaunchAgent plist without installing it. |
| `npm start -- memory add "<text>"` | Add a Manual Memory Entry to local SQLite without starting an Agent Runtime. It is a topic Memory. |
| `npm start -- memory add --core "<text>"` | Add a core Manual Memory Entry, included in every Turn and Task Run ([Memory in prompts](#memory-in-prompts)). |
| `npm start -- memory list` | List active Memory with `kind` (`core` or `topic`) and `origin` (`manual` or `review`); review-made entries also show `review_id` and `source_message_id`. |
| `npm start -- memory delete <id>` | Soft-delete a Memory entry of either origin. |
| `npm run allowlist:add -- --connect-dir .robin-xai-test --user-id <discord-user-id> --display-name "Ada"` | Add or reactivate a Discord family user for the configured guild. |
| `npm run allowlist:disable -- --connect-dir .robin-xai-test --user-id <discord-user-id>` | Disable a Discord family user without deleting its audit history. |
| `npm start -- ui` | Serve the UI for the selected runtime home on `127.0.0.1`, port 8989 by default. `--port` selects another port; `--host` can select one private LAN IPv4 address. |
| `npm run postgres:migrate -- --url <url>` | Advanced: apply PostgreSQL administrator migrations. |
| `npm run postgres:provision -- <options>` | Advanced: generate PostgreSQL provisioning SQL. |
| `npm run postgres:test -- --connect-dir <home>` | Advanced: check an explicitly configured PostgreSQL connection without starting Discord. |
| `npm run postgres:integration` | Advanced: run the opt-in Docker PostgreSQL acceptance suite. |
| `npm test` | Build and run the test suite. |
| `npm run typecheck` | Type-check without emitting. |
| `/inoai status` | Show the thread's session, queue, and failure counts. |
| `/inoai cancel` | Stop the active Turn. |
| `/inoai reset` | End the session, cancel queued work, keep the archive, and start a fresh session with the next message. |
| `/inoai task create` | Create a one-time or recurring Task in a guild text channel or an existing Task thread. |
| `/inoai task list` | Show Task IDs, states, next due times, and thread links. |
| `/inoai task run`, `pause`, `resume`, `cancel` | Manage a Task by ID, or omit `id` inside its Task thread. |
| `/inoai memory list` | Show active Memory IDs, kinds, and short bodies. |
| `/inoai memory forget id:<n>` | Soft-delete an active Memory. |
| `/inoai memory review` | Run a Memory Review cycle now ([Memory commands](#memory-commands)). |
| `npm start -- role list`, `show`, `equip <id>`, `unequip` | List, show, equip, or unequip the role, also while the agent runs ([Role commands](#role-commands)). |
| `/inoai role list`, `show`, `equip id:<id>`, `unequip` | The same from Discord. |
| `npm start -- connections validate`, `list` | Check or list the runtime home's `connections.json` offline, also while the agent runs ([Connections commands](#connections-commands)). |

The `/inoai` slash commands are owner-only and reply privately. Conversation controls work in a thread the bot owns. Task controls work in an accessible guild text channel or an existing Task thread. Creating from a Task thread places the new thread in its parent channel. Memory and role controls work in any channel of the configured guild.

Allowlist commands use the selected runtime home's SQLite database and
never print credentials. They can run while the core is running (ADR 0025). A
write waits up to 5 seconds for SQLite; if it reports a retryable busy error,
run the command again. Changes apply to later authorization checks.
The configured owner cannot be changed by these commands. Inspect changes in the local SQLite `users` table with:

```sql
SELECT external_user_id, display_name, role, state
FROM users
WHERE transport = 'discord'
ORDER BY id;
```

### Commands while the agent runs

- While the Agent Instance is running, the local CLI supports `allowlist:add`, `allowlist:disable`, `memory add`, `memory delete`, read-only `memory list`, `role equip`, `role unequip`, and read-only `role list` and `role show` (ADR 0031) through short-lived maintenance connections. Use `--connect-dir` to select the runtime home. They are safe to run without stopping the agent.
- The Runtime Home Lock remains held by the runtime. Do not stop or restart it, remove or alter its lock, or edit its SQLite files directly to run these commands.
- SQLite allows one writer at a time. A maintenance write can wait up to the 5-second busy timeout; if it returns the retryable busy error, retry the command. The CLI does not queue the operation indefinitely.
- Allowlist changes affect later authorization checks. Memory and role changes affect later prompt composition only; they do not change an already-composed or in-flight Turn. `memory list`, `role list`, and `role show` are read-only. A role write on a database without `role_equips` fails with `Start the Agent Instance once to upgrade its database.`
- `connections validate` and `connections list` (ADR 0032) read only `connections.json` and `.env` and never open SQLite, so they are safe while the Agent Instance runs and need no maintenance connection.
- This support does not extend to other database-writing commands or IPC. The SPA UI writes only Tasks (ADR 0026) and the Equipped Role (ADR 0031); all other UI data remains read-only. Stopped and fresh homes retain their normal startup behavior.

## Roles

A Role is a switchable working mode, such as a planner or a reviewer ([ADR 0031](docs/adr/0031-equippable-roles.md)). Each Agent Instance has at most one Equipped Role. inoai appends it after `agent.md` for every chat Turn and Task Run. The role ranks below the Agent Profile and inoai safety rules, and it never changes the CLI's tools, sandbox, or approval policy. With no role equipped, only the base profile applies. That is the default.

Only the owner equips or unequips a role, from Discord, the CLI, or the UI. The agent cannot change its own role. Roles need the SQLite store; with the PostgreSQL store, role commands report that roles are not supported.

### Role files

Roles live in the runtime home's `roles/` folder, one file per role: `roles/<role-id>.md`. The file name without `.md` is the role id. An id uses lowercase letters, digits, and hyphens, starts with a letter or digit, and has at most 64 characters. The id `none` is reserved.

A role file looks like this:

```markdown
# Role: Release Reviewer

Reviews release branches for risk before a merge.

## Instructions

Check the diff, the tests, and the changelog. Report risks first.

## Workflow

1. Read the diff.
2. Run the tests.
3. Report findings by severity.
```

- Line 1 is `# Role: <Name>`. No frontmatter: the file must not start with `---`.
- A non-empty summary paragraph follows.
- `## Instructions` and `## Workflow` are required and must not be empty.
- A `##` line inside a fenced code block (```` ``` ```` or `~~~`) does not start a section. A fence that is never closed makes the file invalid (`unclosed code fence`). A role file that was valid before this rule can become invalid after an upgrade; close the fence to fix it.
- The file is at most 48 KB (49,152 bytes).
- Text that looks like a secret (for example `password:`, `token=`, or `Bearer ...`) makes the file invalid. Every surface reports only `secret-like text` and never shows the match.
- A symlink or a non-regular file is invalid. A `.md` file whose name is not a valid id is listed as invalid. Other files are ignored.

Edit a role file at any time. An edit to the equipped role applies from the next Turn, without a restart and without a change note.

### Role catalog

When inoai creates a runtime home's `roles/` folder, it fills it with a catalog of 202 roles. Examples are `planner`, `gem-reviewer`, `task-planner`, and `csharp-expert`. The catalog is converted from the agents in [github/awesome-copilot](https://github.com/github/awesome-copilot) at commit `222eba62d518c27317e917c92e3ec1a7e6729455`. awesome-copilot is licensed under the MIT License, Copyright GitHub, Inc. The license is in [licenses/awesome-copilot-LICENSE.md](licenses/awesome-copilot-LICENSE.md). The vendoring report [src/inoai/roles/catalog-vendoring.md](src/inoai/roles/catalog-vendoring.md) lists the counts and the 28 skipped upstream files: 25 secret-like, 1 without a description, and 2 with an unclosed code fence. The standalone build includes the catalog, and `inoai --licenses` shows its notice.

The catalog is copied only when `roles/` is created. inoai never changes an existing `roles/` folder, so your edits and deletions stay. A newer catalog does not reach an existing folder. To get the current catalog in an existing runtime home, stop the agent, move `roles/` aside, and start the agent again. Then copy back any roles of your own.

Maintainers regenerate the catalog from a local awesome-copilot checkout:

```bash
npm run build
node scripts/convert-awesome-copilot-roles.mjs <path-to-awesome-copilot>
```

The converter rewrites `src/inoai/roles/catalog/`, the vendoring report, and `src/inoai/roles/role-catalog.generated.ts`. A second run on the same checkout gives no diff. It drops frontmatter keys such as `tools`, `model`, and `mcp-servers`. It uses a top-level `##` section whose title ends with "Workflow", "Process", or "Steps" as `## Workflow`, or a fixed default line. It skips and reports secret-like files, files without a description, id clashes, and files that fail the round-trip check. Update the commit in `licenses/README.md` when the upstream commit changes.

### Role commands

| Command | Purpose |
| --- | --- |
| `/inoai role list` | List roles as `<id>: <name> — <summary>`, or `<id>: invalid: <reason>`. The equipped role is marked `[equipped]`. A long list ends with `…and <n> more.` |
| `/inoai role show` | Show the equipped role's name and summary, or `No role is equipped. The base Agent Profile applies.` |
| `/inoai role equip id:<role-id>` | Equip a valid role. It applies from the next Turn. |
| `/inoai role unequip` | Unequip the role. The base profile applies from the next Turn. |
| `npm start -- role list [--connect-dir <home>]` | Print the roles as one JSON array: `id`, `name`, `valid`, `reason`, `equipped`. |
| `npm start -- role show` | Print `{ role_id, name, valid, reason }`. `role_id` is `none` when no role is equipped. |
| `npm start -- role equip <role-id>` | Equip a role. Prints `{ action, role_id, previous, changed }`. |
| `npm start -- role unequip` | Unequip the role. Prints `{ action, role_id: "none", previous, changed }`. |

The standalone CLI uses `inoai role ...` with the same arguments, and `--dir /path/to/agent` instead of `--connect-dir`.

The `/inoai role` commands are owner-only, reply privately, and work in any channel of the configured guild. `/inoai status` shows a `Role:` line: `Role: <name> (<id>)`, `Role: none`, or `Role: <id> (invalid: <reason>)`.

The CLI role commands print one JSON value each, like `memory`. They can run while the agent runs (ADR 0025, ADR 0031). A write waits up to 5 seconds for SQLite. If it reports `SQLite database is busy. Retry the role command shortly.`, run it again. Discord replies with the same message. If the agent has not yet run this version, a role write fails with `Start the Agent Instance once to upgrade its database.` On a running agent, this check runs before the role file is validated.

Every surface refuses an unknown or invalid role and names the reason. Equipping the role that is already equipped changes nothing. Unequipping with no role equipped changes nothing.

### Roles in the UI

Open the agent profile view: select the agent chip at the top of the page, or the agent core in the scene. Its Role block shows:

- the equipped role with its name, summary, and **Unequip**, or a warning when the equipped file is missing or invalid;
- a search box that filters roles by id, name, and summary, and an all, valid, or invalid filter;
- one row per role. Valid roles have **Equip**. Invalid roles show their reason and cannot be equipped.

The list shows at most 200 rows. When more roles match, it shows "Showing the newest 200 · refine the search"; refine the search to find others. The search covers all roles. The UI reads `roles/` but never creates or changes role files, and it shows no full role text. Equip and unequip pass the same security checks as Task writes and are recorded with actor `ui:owner`.

### How a role applies

- A role change applies from the next Turn. A Turn in progress keeps the instructions it started with. The agent session and the thread are kept; no restart or reset is needed.
- A Task Run uses the role that is equipped when the run starts.
- When a Session's role changed since its last Turn, the next prompt starts with `Role changed from <old-id|none> to <new-id|none>.`, before your message or the Task instruction. A new Session gets no note.
- SQLite records a `role_applied` Event (`role=<id|none>`) for a Session when the runtime accepts a Turn with a role that differs from the last recorded one. A Session's first Turn records one, also `role=none` when no role is equipped.
- Earlier role text may stay in the agent's context. Claude CLI and OpenAI-compatible API homes replace the role text each Turn, but Codex, OpenCode, and Anthropic API sessions keep earlier text in their history. The change note tells the model which role is current. For a clean context, run `/inoai reset`. A switch also invalidates the provider's prompt cache once.
- If the equipped role file becomes missing or invalid, the Turn or Task Run fails before the runtime starts. inoai posts `Equipped role <id> is missing or invalid; fix roles/<id>.md or unequip it.` and records a `turn_failed` Event with `reason=role_invalid`. The role stays equipped. The failed message is not replayed; send it again after you fix the file or unequip the role. A recurring Task keeps its schedule and tries again at its next run.

### Role live check

Run this check by hand with a real Discord bot, once on a Codex home and once on a Claude home. Use your normal development runtime homes, not the test suite.

1. If the home's `roles/` folder was created before the catalog existed, stop the agent, move `roles/` aside, and continue. Start the agent: `npm start -- --connect-dir <home>`. Check that `roles/` now holds about 202 files, including `planner.md` and `gem-reviewer.md`.
2. In Discord, run `/inoai role equip id:planner`. Expect "Role equipped: Planning mode instructions (planner). Previous: none. It applies from the next Turn." Run `/inoai status` and expect `Role: Planning mode instructions (planner)`.
3. Mention the bot with a short request, for example "@inoai add a dark mode toggle to a settings page". Expect a reply in the planner's style: an implementation plan, with no code edits. Note the thread.
4. Without restarting the agent, switch from the CLI: `npm start -- role equip gem-reviewer --connect-dir <home>`. Expect JSON with `"role_id":"gem-reviewer"`, `"previous":"planner"`, and `"changed":true`.
5. In the same thread, send another message, for example "Review the plan above for risks." Expect a reply in the reviewer's style: findings and risks, not a new plan.
6. Check SQLite (read-only). A development home may already have older rows, so check the last rows, not the only rows. Run `SELECT session_id, detail, created_by FROM events WHERE event_type='role_applied' ORDER BY id DESC LIMIT 5;`. For the thread's Session, the newest row is `role=gem-reviewer`; the row before it is `role=planner`. Both have actor `conversation-worker`. Run `SELECT role_id, equipped_by, unequipped_by FROM role_equips ORDER BY id DESC LIMIT 2;`. The newest row is `gem-reviewer`, equipped by `cli:owner`, with no `unequipped_by`. The row before it is `planner`, equipped by `discord:owner` and unequipped by `cli:owner`.
7. Start the UI: `npm start -- ui --connect-dir <home>`. Open the agent profile view. Expect the Role block to show `gem-reviewer` as equipped, the count of about 202 roles, and the note "Showing the newest 200 · refine the search" before you search. Search for `planner`. Expect `planner`, `task-planner`, and other planner roles. Select **Equip** on `planner`. Send a third message in the same thread and expect a planner-style reply again. Select **Unequip** and expect "No role equipped. The agent uses agent.md only." in the block; `/inoai status` shows `Role: none`.
8. Optional failure check: equip a role, then rename its file in `roles/`. Send a message and expect the notice `Equipped role <id> is missing or invalid; fix roles/<id>.md or unequip it.` Rename the file back and send the message again.

Record, for each provider: the agent version, the replies from steps 3 and 5 (and step 7), whether each reply followed its role, and any deviation.

## Connections

A Connection is an MCP server that one runtime home adds for its agent ([ADR 0032](docs/adr/0032-external-app-connections.md)). The agent can then call the server's allowed tools in chat Turns and Task Runs. Connections work on Claude homes and on `anthropic-api` homes ([Connections on Anthropic API homes](#connections-on-anthropic-api-homes)); other providers ignore the file. On Claude homes they are added on top of your own Claude MCP servers; inoai never changes your global Claude configuration.

To connect a REST API, put an MCP server in front of it. OAuth sign-in for remote servers is not supported; use a header or env secret.

### Connections file

Each runtime home can have a `connections.json`, next to its `.env`. inoai never creates it. With no file, the home has no connections. Keep it owner-only, like `.env`.

```json
{
  "version": 1,
  "connections": {
    "github": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}" },
      "allow": ["search_issues", "get_issue"]
    },
    "docs": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_API_KEY}" },
      "allow": ["search"]
    }
  }
}
```

- `version` is `1`. The top level has only `version` and `connections`.
- A connection name uses 1 to 32 of `a-z`, `0-9`, `-`, and `_`. It starts with a letter or digit and has no `__`. Use names that differ from your global MCP servers (see [How connections apply](#how-connections-apply)).
- `type` is `stdio` or `http`.
  - `stdio`: `command` (required), `args` (a list of strings), and `env` (an object of strings).
  - `http`: `url` (required) and `headers` (an object of strings).
- `allow` is optional. It is a list of tool names, or `"all"`. A tool name uses 1 to 64 of letters, digits, `_`, and `-`. With no `allow`, the server starts, but its tool calls are denied.
- Unknown keys are rejected.
- A symlink, a non-regular file, a file over 262,144 bytes, and bad JSON are invalid.

### Secrets in .env

Put every secret in the runtime home's `.env` and refer to it by name as `${NAME}`, in `env`, `headers`, `url`, or `args`. For the example above, `.env` holds `GITHUB_TOKEN=…` and `DOCS_API_KEY=…`.

- `${NAME}` is the only reference form. `NAME` starts with a letter or `_` and has only letters, digits, and `_`. A bare `$NAME` stays literal text.
- Every referenced name needs a non-empty value in `.env`. An empty value counts as missing. A value that contains `${` is refused.
- inoai's own keys cannot be referenced: `DISCORD_*`, `ANTHROPIC_API_KEY`, and `POSTGRES_*`.
- A literal value that looks like a secret is refused, for example `--token=abc123`, `Bearer abc…`, or a `ghp_…` token. A key name or a reference name that itself looks like a secret is also refused.
- Under an `env` or `headers` key whose name contains `password`, `passwd`, `secret`, `token`, `api_key`, `api-key`, `apikey`, or `authorization` (any case), the value must be exactly one `${NAME}`. It may follow one scheme word: `Bearer `, `Basic `, or `token `. The words are case-sensitive and take exactly one space. So `"Authorization": "Bearer ${DOCS_API_KEY}"` is accepted, and a plain value such as `"TOKEN_TYPE": "bearer"` is rejected. Rename the key, or move the value to `.env`.

At each Turn, inoai fills in the values and writes a private Claude MCP config file (`0600`, in a new `0700` temporary folder). It passes the file with `--mcp-config` and deletes the folder when the Turn ends. Each secret reaches only its own server. Secret values never go in argv, Claude's own environment, SQLite, logs, Discord, or the UI. The filled-in secret is on local disk, owner-only, for the length of one Turn.

### Connections commands

The commands read only `connections.json` and the names and values in `.env`. They never open SQLite and never print a value, so they are safe while the agent runs.

| Command | Purpose |
| --- | --- |
| `npm start -- connections validate [--connect-dir <home>]` | Check the schema, the names, the references against `.env`, the refused keys, and literal secrets. |
| `npm start -- connections list [--connect-dir <home>]` | Print one JSON array with each connection's `name`, `type`, and `allow`. |

The standalone CLI uses `inoai connections validate` and `inoai connections list`, with `--dir /path/to/agent` instead of `--connect-dir`.

`validate` prints one of:

```text
inoai connections file is valid: <home>/connections.json (2 connections)
inoai connections: none (no connections.json in <home>)
Invalid connections file <home>/connections.json: <reason>
```

The last one exits with status 1. Example reasons:

- `connection "docs" has unknown key "extra"`
- `connection "docs" headers Authorization refers to DOCS_API_KEY, which is missing or empty in .env`
- `connection "github" env GITHUB_PERSONAL_ACCESS_TOKEN refers to DISCORD_BOT_TOKEN, an inoai key that cannot be shared`
- `connection "github" args[0] has a secret-like literal value; use a ${NAME} reference to .env`

A valid file can also print warnings before the result line:

```text
Warning: connection "docs" allows all of its tools; prefer a list of tool names
Warning: connection "notes" allows no tools; its tool calls will be denied
```

`list` prints, for the example above:

```json
[{"name":"github","type":"stdio","allow":["search_issues","get_issue"]},{"name":"docs","type":"http","allow":["search"]}]
```

It never prints `command`, `args`, `url`, `headers`, `env`, or `.env` values. With no file it prints `[]`. An invalid file fails like `validate`.

### How connections apply

- **Claude and Anthropic API homes.** On Codex, OpenCode, `openai-compatible`, and `antigravity` homes, a `connections.json` only prints this warning at startup: `Warning: connections.json is ignored; connections are supported only on Claude and Anthropic API homes in this version.` Those homes still start and run Turns, even with an invalid file. `anthropic-api` homes have their own rules: see [Connections on Anthropic API homes](#connections-on-anthropic-api-homes).
- **Next Turn.** Each chat Turn and Task Run reads the file when it starts. On Claude homes an edit applies from the next Turn, without a restart. A Turn in progress keeps its servers.
- **Task Runs** use connections the same way chat Turns do. Memory Reviews never use them.
- **Permissions.** Each `allow` entry becomes a Claude `--allowedTools` entry: `mcp__<name>__<tool>`, or `mcp__<name>` for `"all"`. They are added to `CLAUDE_ALLOWED_TOOLS`. Other tools of the server are denied, and the agent answers without them. Prefer a list of read-only tools to `"all"`.
- **Your own allow rules still apply.** Claude applies the `permissions.allow` rules in your global and project Claude settings to connection tools by name, including broad patterns. A tool that `allow` leaves out can still run when one of your rules matches it. inoai does not read or change those rules.
- **Name clashes.** A connection with the same name as one of your global MCP servers hides that server for the Turn, and your allow rules for that name apply to the connection. Use distinct names.

### Connections on Anthropic API homes

An `anthropic-api` home uses Anthropic's server-side MCP connector ([ADR 0035](docs/adr/0035-connections-on-api-and-antigravity.md)). Anthropic's servers connect to your MCP server, so it must be reachable from the internet.

- **Only public https servers with a bearer token.** The file is invalid on these homes when a connection is `stdio`, when its `url` is not written starting with `https://` (a URL that is wholly a `${NAME}` reference is refused too), or when it has any header other than one `Authorization: Bearer ${NAME}`. Startup refuses such a file, and `inoai connections validate`, `/inoai status`, and the UI report it as invalid. If an older `anthropic-api` home had a `connections.json` that was ignored before, check it with `inoai connections validate` before you upgrade.
- **Allowed tools.** Only the tools in `allow` are offered to the model; `"all"` offers every tool of the server, and an empty list offers none.
- **Per thread, not per Turn.** A thread's connections and their allowed tools are fixed on its first Turn, because changing a thread's tools can make later Turns fail on current models. A connection you add, or an `allow` change, applies to new threads, or to an existing thread after `/inoai reset`. A rotated token or a changed URL applies from the next Turn. Threads started before connections existed get them only after `/inoai reset`.
- **A connection removed from the file** fails the thread's next Turn with `This thread's connections changed in connections.json. Use /inoai reset to start a new session with the current connections.` A Task Run fails with the same notice and keeps its schedule.
- **Status.** The API does not report whether a server connected. A connection shows `connected` when the agent used it in that Turn, and `unknown` otherwise. `unknown` adds no reply note on these homes. A Turn that fails before the runtime reports any status (for example `connections_changed`) records none.
- **A server that cannot be reached** fails the Turn before anything runs, with `Connection <name> could not be reached or rejected its credentials; check connections.json and .env.` The connection's status becomes `failed`. Fix or remove the connection, then send the message again. How the API reports a rejected token is not confirmed yet; another API error shows the generic "I can't confirm whether that turn completed…" notice.
- **Data.** The token goes to Anthropic in every request, and tool calls and results pass through Anthropic. The MCP connector is not eligible for zero data retention. Tool results are saved in the thread's history in SQLite, like web results.
- **Live check.** After `npm run build`, run `INOAI_LIVE_ANTHROPIC_MCP=1 node --test dist/inoai/test/agent-runtime/anthropic-api-mcp-live.test.js` with `ANTHROPIC_API_KEY`, `INOAI_LIVE_MCP_URL` (a public https MCP server), `INOAI_LIVE_MCP_TOOL` (a tool that takes no required input), `INOAI_LIVE_MCP_UNLISTED_TOOL`, and optional `INOAI_LIVE_MCP_TOKEN` in your shell. It spends API credit and writes nothing to disk.

### Connection status

Claude reports each server's status when it starts a Turn. inoai records one `connection_status` Event per connection per Turn, with `detail` `name=<name> status=<status>`. The status is `connected`, `failed`, `needs_auth`, or `unknown`. A connection that Claude does not list counts as `failed`. If the Turn ends before Claude reports, each connection is recorded as `unknown`. A Turn that never reaches the runtime records nothing.

`/inoai status` shows a `Connections:` line:

| Line | Meaning |
| --- | --- |
| `Connections: none` | No `connections.json`, or a file with no connections. |
| `Connections: github (connected), docs (failed)` | Each connection with the status from its newest Turn. |
| `Connections: docs (not used yet)` | The connection has no recorded status yet. |
| `Connections: docs (status unknown)` | The store cannot read statuses (the PostgreSQL store). |
| `Connections: invalid (run inoai connections validate)` | The file fails the schema check. |
| `Connections: ignored (Claude and Anthropic API only)` | A home whose provider ignores connections has a file. |

The line shows at most 20 names, then `and <n> more`.

In the UI, open the agent profile view. The read-only Connections block is below the Role block and starts collapsed. Its summary shows status counts such as `1 connected, 1 failed`, or a state:

- no file: `None`, and `No connections.json in this runtime home` when expanded;
- a valid file with no connections: `None`, and `connections.json has no connections` when expanded;
- a valid file: one row per connection with its name, type, `Tools:` list (`all tools` or `no tools` when it applies), and a `connected`, `failed`, `needs auth`, `unknown`, or `not used yet` status;
- an invalid file: `Invalid connections.json`, and `connections.json is invalid. Turns fail until you fix it. Run inoai connections validate.` when expanded;
- a home whose provider ignores connections: `Ignored (Claude and Anthropic API only)`, and `connections.json is ignored. Connections work only on Claude and Anthropic API homes in this version.` when expanded.

The UI shows only names, types, allowed tools, and status. It never shows commands, URLs, headers, or env values, never reads `.env`, and never writes `connections.json`. The UI and the status line check the schema only, plus the [Anthropic API rules](#connections-on-anthropic-api-homes) on those homes. A missing `.env` reference, a refused key, or a literal secret shows as valid there; run `inoai connections validate` for the full check. The UI takes the provider from the newest Session. A home with no Session yet is shown like a Claude home.

### Connection failures

- **Invalid file at startup.** A Claude or `anthropic-api` home refuses to start and prints `Invalid connections file <home>/connections.json: <reason>`.
- **Invalid file while running.** The Turn or Task Run fails before the runtime starts. inoai posts `The connections file connections.json is invalid: <reason>. Fix it, then send a fresh request.` and records a `turn_failed` Event with `reason=connections_invalid`. The message is not replayed; send it again after you fix the file. A failed Task Run writes the notice to its `result.md`, and a recurring Task tries again at its next run.
- **A server that does not start.** The Turn still runs and answers without that server. The reply ends with one note per connection that is not connected:
  - `Connection <name> failed to start.`
  - `Connection <name> needs authentication; check its credentials in .env.`
  - `Connection <name> reported an unknown status.`

  A completed Task Run's `result.md` gets the same notes in a `## Connections` section, after `## Files`.
- **A tool that is not allowed.** Claude denies the call. When the Turn still answers, inoai posts `Claude skipped some tool calls that need approval and answered without them. To allow a tool, add it to CLAUDE_ALLOWED_TOOLS in this runtime home's .env.` For a connection tool, add it to the connection's `allow` list instead.

### Connections limits

- inoai cannot detect every secret. These pass the checks:
  - a raw secret under a neutral key, such as `X-Auth` or `GH_PAT`;
  - user info in a URL, such as `https://user:pass@host/`;
  - literal text after a reference in `args`, such as `--token=${X}abc`.

  Put every secret in `.env` and use a `${NAME}` reference.
- inoai does not check URLs or commands beyond the schema. You are responsible for trusting each server. A `stdio` server runs as you, with your file access. Tool results can contain prompt injection, especially from remote servers. Allow only the tools you need.
- The status is the one Claude reported when the Turn started. A server that fails later in the Turn is not tracked.
- No OAuth, no Codex, OpenCode, `openai-compatible`, or `antigravity` support, and no management from Discord or the UI in this version. `anthropic-api` homes support only public https servers with a bearer token.

### Connections live check

Run this check by hand on a Claude home with a real Discord bot, against a local Knowledge Grid. Use your normal development Claude home, not the test suite.

Before you start:

- The home has `AGENT_PROVIDER=claude`, and `claude` is signed in.
- Knowledge Grid runs locally: the local dev stack at `http://127.0.0.1:3000/mcp`, or the demo (`npm run demo:up` in the Knowledge Grid repository) at `http://localhost:3000/mcp`.
- You have a per-agent token for it (Knowledge Grid UI, Settings > Account, or the `Authorization` value of your own local `kg-local-dev` MCP entry; copy only the token after `Bearer `). Copy it yourself into the home's `.env` as `KNOWLEDGE_GRID_AGENT_TOKEN=<token>`. Do not paste it into chat or into `connections.json`.
- **Precondition:** no allow rule of yours matches `mcp__kg-demo`. Check `permissions.allow` in `~/.claude/settings.json` and in the project folder's `.claude/settings.json` and `.claude/settings.local.json`. Entries such as `mcp__kg-demo`, `mcp__kg-demo__*`, or a broad `mcp__*` would allow `create_page` and break step 5. Also check that `claude mcp list` has no server named `kg-demo`.

Steps:

1. Write `<home>/connections.json`. Use the URL your Knowledge Grid serves:

   ```json
   {
     "version": 1,
     "connections": {
       "kg-demo": {
         "type": "http",
         "url": "http://localhost:3000/mcp",
         "headers": { "Authorization": "Bearer ${KNOWLEDGE_GRID_AGENT_TOKEN}" },
         "allow": ["search_grid", "get_page", "list_pages"]
       }
     }
   }
   ```

2. Validate: `npm start -- connections validate --connect-dir <home>`. Expect `inoai connections file is valid: <home>/connections.json (1 connection)` and no warning. Run `npm start -- connections list --connect-dir <home>`. Expect `[{"name":"kg-demo","type":"http","allow":["search_grid","get_page","list_pages"]}]`.
3. Start the agent: `npm start -- --connect-dir <home>`. If it already runs, keep it running. Run `/inoai status`. Expect `Connections: kg-demo (not used yet)`, or the status from an earlier Turn.
4. **Allowed call.** Mention the bot, for example "@inoai use the kg-demo search_grid tool to search the grid for onboarding, and list the page titles you find." Expect a reply with results from Knowledge Grid and no connection note. Run `/inoai status`. Expect `Connections: kg-demo (connected)`.
5. **Denied call.** In the same thread, send "Call the kg-demo create_page tool now to create a page titled inoai live check. Do not use any other tool." Expect a reply that says the page could not be created, and the note `Claude skipped some tool calls that need approval and answered without them. To allow a tool, add it to CLAUDE_ALLOWED_TOOLS in this runtime home's .env.` Check in Knowledge Grid that no page or submission was created. If no note appears, the model did not try the call; ask again and name the tool.
6. **Server down.** Stop Knowledge Grid (for the demo, `npm run demo:down`, or stop the dev stack). Send another message in the thread, for example "Search the grid for onboarding again." Expect a reply that ends with `Connection kg-demo failed to start.` Run `/inoai status`. Expect `Connections: kg-demo (failed)`.
7. **UI.** Start the UI: `npm start -- ui --connect-dir <home>`. Open the agent profile view. Expect the collapsed Connections block to show `1 failed`. Expand it. Expect one row: `kg-demo`, `http`, `Tools: search_grid, get_page, list_pages`, and a `failed` status. Expect no URL and no token anywhere on the page. Start Knowledge Grid again.
8. **Invalid file.** Copy the file aside: `cp <home>/connections.json <home>/connections.json.bak`. Edit `connections.json` and add `"extra": 1` inside `kg-demo`. Run `npm start -- connections validate --connect-dir <home>`. Expect `Invalid connections file <home>/connections.json: connection "kg-demo" has unknown key "extra"` and exit status 1. Without restarting the agent, send a message in the thread. Expect the notice `The connections file connections.json is invalid: connection "kg-demo" has unknown key "extra". Fix it, then send a fresh request.` Run `/inoai status`. Expect `Connections: invalid (run inoai connections validate)`. Reload the UI. Expect `Invalid connections.json`.
9. **Restore.** Run `mv <home>/connections.json.bak <home>/connections.json`. Validate again and expect the valid line. Send the message from step 8 again. Expect a normal reply with no connection note, and `Connections: kg-demo (connected)` in `/inoai status`.
10. **SQLite (read-only).** Open the database with `sqlite3 -readonly <home>/inoai.sqlite`. A development home may already have older rows, so check the newest rows.
    - `SELECT session_id, message_id, detail, created_by FROM events WHERE event_type='connection_status' ORDER BY id DESC LIMIT 4;` Expect four rows for the thread's Session, newest first: `name=kg-demo status=connected` (step 9), `name=kg-demo status=failed` (step 6), `name=kg-demo status=connected` (step 5), and `name=kg-demo status=connected` (step 4). All have actor `conversation-worker`. The step 8 Turn has no row. If you repeated step 5, it added one more `connected` row; raise the limit by one.
    - `SELECT detail, created_by FROM events WHERE event_type='turn_failed' ORDER BY id DESC LIMIT 1;` Expect `reason=connections_invalid` with actor `conversation-worker`.
    - `SELECT detail FROM events WHERE event_type='approval_unsupported' ORDER BY id DESC LIMIT 1;` Expect `declined: no safe action preview; turn=completed; denials=<n>` from step 5, with `<n>` at least 1.
    - `SELECT COUNT(*) FROM events WHERE detail LIKE '%Bearer%';` Expect `0`.

Optional: stop the agent, add `"extra": 1` again, and start it. Expect startup to refuse with `Invalid connections file <home>/connections.json: connection "kg-demo" has unknown key "extra"`. Restore the file and start again.

Record: the Claude CLI version, which Knowledge Grid URL you used, the replies from steps 4, 5, and 6, the SQLite rows from step 10, and any deviation.

## Tasks

The owner creates and manages Tasks with `/inoai task` commands, by asking in chat ([Tasks from chat](#tasks-from-chat)), or in the local UI ([Tasks in the UI](#tasks-in-the-ui)).

The configured owner can create a Task in any accessible guild text channel or an existing Task thread. The bot creates a dedicated thread, Conversation, and Agent Session for it. A one-time Task waits for `/inoai task run`; a recurring Task first becomes due one interval after creation. Use the slash command options shown by Discord, for example:

```text
/inoai task create goal:"Write a Markdown project summary" type:One time
/inoai task create goal:"Write a daily HTML report" type:Recurring interval:1 unit:Days
/inoai task list
/inoai task run id:1
/inoai task pause id:2
/inoai task resume id:2
/inoai task cancel id:2
```

`goal` and `type` are required. Recurring Tasks also require a positive whole-number `interval` and `unit` of Hours or Days. For `run`, `pause`, `resume`, and `cancel`, omit `id` only when using the command inside that Task's thread. `list` shows the IDs and next due times. A completed one-time Task cannot run again; create another Task for a new run.

Messages you send in a Task thread are saved as guidance for its next run. They do not start ordinary chat Turns or change a run already in progress. Each run makes one Agent Runtime iteration. Only one Task Run starts at a time per Agent Instance, and queued chat takes priority. If chat arrives during a Task Run, that run finishes before chat; chat then runs before another Task Run. A Task Run also waits for an active Memory Review to settle.

The in-process scheduler checks for due Tasks at startup and about once per minute; the external Heartbeat Supervisor remains health-only. After downtime it runs an overdue Task once, without replaying missed intervals. A failed or restart-interrupted run is recorded as failed and never retried automatically; use `run` for a manual retry. Pausing prevents new runs while letting an active run finish. For a Task created with `/inoai task create`, the next due time is one interval after a run completes or fails, and resuming restores its existing due time. A Task with a UI schedule follows the rules in [Tasks in the UI](#tasks-in-the-ui); resuming it, also with `/inoai task resume`, recalculates its next run from now. `/inoai task cancel` ends the Task and stops its active run.

For requested files, the agent is directed to write under the selected runtime home's `results/<task-id>/<run-id>/`. Each run gets a new directory, so earlier output remains. inoai posts the run summary and relative file paths in the Task thread and uploads a copy of each produced file to Discord. If an upload fails, the local file remains and the thread receives its relative path. Keep these files in your runtime-home backup plan; SQLite stores the paths and run history, not the file contents.

A completed, failed, or cancelled run also gets `results/<task-id>/<run-id>/result.md`, written by inoai. It holds the run times and state, the instruction, the expected output, the full answer or a safe failure reason, and the list of other files in the run folder. A run stopped by `/inoai task cancel` gets `State: cancelled` and the note "Cancelled by the owner." A run interrupted by a restart gets `State: failed` with "Interrupted by restart" when the agent next starts. It stays local: inoai does not upload it to Discord. A run that fails before its run folder exists has no `result.md`, and neither does a cancelled or restart-interrupted run whose run folder is unsafe.

### Tasks from chat

You can also ask for a Task in an ordinary conversation with the agent, for example "every weekday at 9, check the failing CI jobs and give me a short summary". The agent replies and inoai posts a task card in the thread. Nothing is saved until you click the card (ADR 0027).

- A new-task card shows the title, instruction, expected output, schedule, next three runs, time zone, where reports go, and when the card expires. Long text is cut on the card; the full text is saved.
- **Create** saves the Task. **Cancel** discards the card. A later click creates nothing; it shows the card's state.
- To change a proposal, reply in chat. The agent posts a revised card, and the old card says "Replaced by a newer card."
- You can also ask to edit, run now, pause, resume, or cancel an existing Task, for example "pause the CI summary". The card shows the action and the Task; click **Confirm** to apply it. These follow the same rules as the UI and `/inoai task …`. Cancel ends the Task and stops a run in progress, as `/inoai task cancel` does.
- Ask "what tasks do I have". The agent answers from the list of up to 20 active and paused Tasks that inoai gives it on your turns. No card is posted.
- A card expires after 24 hours, when a newer card replaces it, when you run `/inoai reset`, or at startup if it is overdue. An expired or resolved card loses its buttons and shows its state.
- Only the owner can use these. The agent gets task instructions only on your turns in normal conversations started by a mention; messages in Task threads stay guidance notes. Other users' clicks get a private refusal and change nothing.
- Discord-created Tasks use the optional `OWNER_TIMEZONE` from the runtime home's `.env`, for example `OWNER_TIMEZONE=Asia/Singapore`. When it is blank or unset, the host time zone is used. An unknown zone fails configuration. The card always shows the zone.

Where reports go:

- **`DISCORD_TASK_CHANNEL_ID` unset:** Create opens a thread named after the title in the conversation's parent channel. The card links to it, and every run report goes there.
- **`DISCORD_TASK_CHANNEL_ID` set:** the first run opens a thread named after the title in the task channel, as for UI-created Tasks. Later reports go there.

Known limits: a card waiting to be posted is lost if inoai restarts, and its proposal waits until it expires or is replaced. A crash during Create can leave a thread without a Task; the card says the creation failed. A failed card edit is not retried, so a later click on a replaced card may say "Expired" instead of "Replaced by a newer card." A task block that the agent shows as an example inside another code block becomes a real card. `/inoai task …` remains available as a fallback.

### Tasks in the UI

Talk to the agent in Discord once before creating tasks from the UI. A UI-created Task copies its user, workspace, and agent provider from the most recent owner session; without one, the UI refuses to create a Task. Its runs still use the active `AGENT_PROVIDER`.

Open the local UI with `npm start -- ui` (add `--connect-dir inoai-connect-<name>` for another runtime home), then open the Tasks drawer:

- **New task** opens a form with a title (required, up to 100 characters), an instruction (required), an optional expected output, a schedule, and a time zone. The time zone defaults to the browser's zone. A preview shows the next three runs; the server checks the schedule again when you save.
- **Edit** changes the title, instruction, expected output, and schedule of an active or paused Task. It is not available while a run is in progress.
- **Run now** makes an active Task due now; the scheduler starts it within about a minute. It counts toward the run limit. For a daily, selected-days, or weekly Task it is an extra run: the next scheduled time still runs, even a few minutes later. For an every-N-hours Task, the next run is N hours after the Run now run ends. For a once-at-a-time Task, Run now replaces the scheduled time: it is the Task's one run, and the Task then completes.
- **Pause** stops new runs; a run in progress finishes. **Resume** recalculates the next run from now. A Task created with `/inoai task create` keeps its existing due time.
- **Cancel** asks for confirmation, then stops all future runs. A run in progress finishes. Unlike `/inoai task cancel`, the UI does not stop the active run.
- Completed and cancelled Tasks are read-only. Nothing is deleted.
- Each Task shows its newest 20 runs. Select a run to read its `result.md`. A cancelled run shows `State: cancelled`; a run interrupted by a restart shows `State: failed` with "Interrupted by restart".

Schedule kinds, all in the Task's time zone:

| Kind | Runs |
| --- | --- |
| Once, now | At the next scheduler check. |
| Once, at a time | At the chosen time. |
| Every N hours | N whole hours (at least 1) after creation, then N hours after each run ends. |
| Daily | Every day at `HH:MM`. |
| Selected days | At `HH:MM` on the chosen weekdays. |
| Weekly | At `HH:MM` on one weekday. |

Repeating kinds accept an optional stop date ("Until") and an optional run limit. When either is reached, the Task becomes completed. Failed runs count toward the run limit, and the Task moves to its next scheduled time; a failed one-time Task ends completed. On a daylight saving change, a skipped local time runs at the first valid time after the gap, and a repeated local time runs once.

The UI server listens on `127.0.0.1` by default. Every request needs a `Host` header of `127.0.0.1:<port>` or `localhost:<port>`, with the port included; any other Host gets 403 on every path. To serve one private LAN interface, run `npm start -- ui --connect-dir .inoai-connect-robin --port 1133 --host 192.168.50.120` and open `http://192.168.50.120:1133` from a device on that LAN. Replace the address if this machine's LAN address changes. `--host` rejects wildcard, public, and hostname values. On a LAN bind, only `<selected-address>:<port>` is accepted as `Host`. The page `/` accepts GET and HEAD, and `/api/ui-data` accepts GET; other methods get 405. Unknown paths get 404. Task and role writes pass further checks (ADR 0026, ADR 0031).

LAN mode has no password or TLS. Any device that can reach the selected address and port can read UI data and use the page's write token to change Tasks and the equipped role. Use it only on a trusted LAN. The token and same-origin checks block cross-site writes, not another LAN visitor.

The UI writes only Tasks and the equipped role ([Roles in the UI](#roles-in-the-ui)). It never reads `.env`, and it hides credential-shaped text. If a field shows hidden values, re-enter that text before you save an edit; the form refuses to save the hidden placeholder. Changes made while the agent is stopped take effect when it next starts. The UI does not create or upgrade the database; start the agent once first.

A UI-created Task has no Discord thread unless you set the optional `DISCORD_TASK_CHANNEL_ID` in the runtime home's `.env` to a channel ID (digits only). When it is set, the first run creates a thread named after the Task title in that channel and later run reports go there. The bot needs permission to post and create threads in it. Do not use the `DISCORD_STATUS_CHANNEL_ID` channel: inoai ignores messages in threads of the status channel, so Task thread guidance would be dropped.

Task runs follow the active `AGENT_PROVIDER` ([ADR 0028](docs/adr/0028-task-runs-follow-active-provider.md)). When a run starts and its Task's session belongs to another provider, inoai moves that session to the active provider and starts a fresh agent session. Until a run completes under the new provider, each run also gets the previous run's answer and the Task thread messages so far, both shortened to a fixed size. The run stays in the same Task thread. You do not need to create the Task again. Chat threads are different: a thread bound to another provider still needs `/inoai reset` or a new thread.

## Heartbeat Supervisor

The supervisor is optional. It starts one inoai child and checks its process,
local lock, and a bounded read-only SQLite query every 60 minutes. It applies
the policy in [ADR 0019](docs/adr/0019-external-heartbeat-supervisor.md).
Normal core startup stays unchanged. The primary test runtime is
`.robin-xai-test`. Foreground execution accepts `--connect-dir`; without it, it
selects the default runtime home (`.inoai-connect` if it exists, else `inoai-connect`). LaunchAgent commands default to `.robin-xai-test`.

### Prepare and test in the foreground

Run commands from the selected checkout. Use Node.js 22.23.4+, 24.22.1+,
or 26.12.1+ on macOS.
Build the checkout and configure the selected runtime home with a valid `.env`
and `agent.md`. The child opens or creates its local `inoai.sqlite`; no PostgreSQL
service, provisioning, or Docker step is required. The child also
needs its configured Discord bot and authenticated agent CLI.

Stop any existing core or supervisor for this runtime home before starting
another. Unload an existing LaunchAgent before foreground testing. The local
runtime-home lock rejects a second core writer. Do not share a runtime home
between machines. UI and read-only tools may inspect SQLite. The UI writes only
Tasks and the equipped role (ADR 0026, ADR 0031), and the live maintenance commands may write while the core
runs (ADR 0025); stop the core before running other local write commands. A
second supervisor can still start and retry rejected children, so use only one
supervisor.

```sh
npm run build
npm run validate -- --connect-dir .robin-xai-test
npm start -- heartbeat --connect-dir .robin-xai-test
```

The supervisor starts the compiled child directly with Node, without a shell.
The first health check runs 60 minutes after child launch. Checks do not send
Discord requests; the child sends its normal startup notice, also after a
successful restart. Use Ctrl-C or SIGTERM to stop the supervisor and child.
Stop waits for confirmed child exit.

### Active setup: one-command service deployment

The foreground workflow is useful for diagnostics but is not a suitable normal
deployment flow. An operator should not need to keep a terminal open, identify
stale locks, or manually coordinate a core process and a supervisor. A stale
lock is safe to reclaim only after the recorded owner is proven dead; database
files and WAL/SHM files must never be removed as part of this recovery.

Use the active setup command for normal background deployment:

```sh
npm start -- heartbeat setup --connect-dir .robin-xai-test
```

`--connect-dir` is required. Setup never selects a default runtime home. It
does not build source code or install dependencies, so run `npm run build`
before setup and ensure that `dist/index.js` exists.

Setup performs these actions in order:

1. Validate macOS, the compiled entrypoint, the selected runtime home, and its
   lock ownership before changing service state.
2. Render a target-specific plist with `RunAtLoad` and `KeepAlive` enabled. The
   plist captures the setup process's `PATH` so user-installed agent CLIs remain
   available when launchd starts the service.
3. Reuse an unchanged healthy service without a restart. For configuration
   drift, stop and unload only the known target service, then replace its plist
   atomically.
4. Load and kickstart the target service.
5. Verify the service, supervisor, child, and child-owned runtime lock within
   10 seconds. Setup does not wait for the hourly health check or Discord
   readiness.

The command is safe to repeat. It does not create duplicate services. If
activation or verification fails, setup restores the previous plist and loaded
service state, or removes the new service when no previous service existed. It
retains local diagnostics and does not leave a failed `KeepAlive` retry loop.

Lock safety remains strict. Setup may stop and unload only its exact target. It
must not kill an independently running core. Startup may reclaim only a lock
whose recorded owner is proven dead. Missing or proven stale locks follow
normal startup recovery. Live, malformed, foreign, or unverifiable locks fail
closed and are never deleted. Never remove the SQLite database or its WAL/SHM
files to recover from a lock or health failure.

Setup prints sanitized human-readable status. It does not print credentials,
lock contents, child output, environment values, or full local paths. The
existing `render`, `install`, `status`, `stop`, `unload`, and `uninstall`
commands remain available for advanced diagnostics and manual control.

### Logs and failure behavior

Supervisor events are recorded in `~/Library/Logs/inoai/heartbeat.log`;
failures are recorded in `~/Library/Logs/inoai/heartbeat-error.log`.

```sh
tail -f ~/Library/Logs/inoai/heartbeat.log ~/Library/Logs/inoai/heartbeat-error.log
```

Supervisor records contain timestamps and fixed event names. They exclude raw
driver errors, credentials, environment values, and child output. Child stdout
and stderr are discarded. The LaunchAgent uses these same files for supervisor
stdout and stderr. No log rotation is supplied.

| Condition | Behavior |
| --- | --- |
| Live child, matching local lock, successful read-only SQLite query | Record `healthy` and check again after 60 minutes. |
| One SQLite probe failure | Record `degraded` and keep the child. A healthy check resets the failure count. |
| Two consecutive SQLite probe failures | Record `restart`, stop the child, and start a replacement. Each database probe has a five-second deadline. |
| Proven stale local lock or dead child detected by a health check | Recover without waiting for a second failed check. Startup reclaims only a proven stale lock. |
| Child exit or spawn failure | Retry after ten seconds. Allow three replacement attempts in a rolling five-minute window, then record `retry-limit` and exit with code 1. |
| Missing, malformed, foreign, or unverifiable lock; unverifiable child | Record `health-blocked`, stop the child, and exit with code 1. Do not delete the lock. |
| Child does not exit after SIGTERM | Send SIGKILL after ten seconds. Wait for confirmed exit before any replacement. |

The hourly check cannot prove Discord or agent-provider readiness. The SQLite
probe opens the selected home's `inoai.sqlite` read-only in a worker and queries
`sqlite_schema`. It never creates, migrates, recovers, or writes the database.
Its five-second deadline cancels the worker. SQLite WAL/SHM files are normal
artifacts and are not stale-lock evidence. If SIGKILL produces no exit event,
the supervisor retains ownership and waits.

For `health-blocked`, inspect local lock ownership before any manual action.
For SQLite probe failures, check the selected home's database file, file
permissions, and disk availability. Do not delete the database or its WAL/SHM
files to clear a health failure. For repeated child exits,
unload the service, then run the normal core in the foreground to obtain its
safe startup diagnostics. Do not remove a lock while its owner can still run.

### Low-level LaunchAgent controls

These commands are explicit low-level controls. `heartbeat setup` is the
active deployment path above. Automated acceptance must not install or enable
the real service.

```sh
npm start -- heartbeat launchagent render --connect-dir .robin-xai-test
npm start -- heartbeat launchagent install --connect-dir .robin-xai-test
npm start -- heartbeat launchagent status --connect-dir .robin-xai-test
```

`render` prints XML without writing files or initializing runtime data.
`install` writes a user plist under `~/Library/LaunchAgents/`, creates the log
directory, and reports the resolved paths. It does not call `launchctl` or load
the service. `RunAtLoad` and `KeepAlive` both default to false. The plist uses
the current Node executable, checkout `dist/index.js`, checkout working
directory, runtime-home name, and user log paths. Its label has the form
`com.inoai.heartbeat.<hash>`; the hash identifies the absolute runtime-home path.
Reinstalling the same target replaces its plist.

To opt into login start or automatic supervisor recovery, pass `--run-at-load`
or `--keep-alive` to `render` or `install`. Unload an already loaded service
before reinstalling with changed options. Installation alone does not update a
loaded service. The supervisor bounds child retries; with KeepAlive enabled,
launchd can restart a failed supervisor under its own throttling.

For manual activation, copy the exact plist path and Label from the installed
plist. Set these shell variables to those values, then load and start it:

```sh
heartbeat_plist='<installed-plist-path>'
heartbeat_label='<Label-from-plist>'
launchctl bootstrap "gui/$(id -u)" "$heartbeat_plist"
launchctl kickstart "gui/$(id -u)/$heartbeat_label"
```

Do this only after the foreground test succeeds and its supervisor has stopped.
When the checkout or Node executable moves, unload and uninstall from the old
checkout first, then build and install from the new checkout. Commands compute
the target from the current checkout and runtime home.

### Service controls

```sh
npm start -- heartbeat launchagent status --connect-dir .robin-xai-test
npm start -- heartbeat launchagent stop --connect-dir .robin-xai-test
npm start -- heartbeat launchagent unload --connect-dir .robin-xai-test
npm start -- heartbeat launchagent uninstall --connect-dir .robin-xai-test
```

`status` reports whether the installed service is loaded; it does not prove
child health. `stop` sends SIGTERM to the supervisor and leaves the service
loaded. KeepAlive can restart it. Use `unload` to remove the service from the
launchd domain and prevent that restart. `uninstall` unloads a loaded service
and removes only its plist. Runtime data and logs remain. Missing plists and
installed but unloaded services are safe. A control failure preserves the plist.

### Isolated acceptance checks

Do not read or change repository-root `inoai-connect*` or `.inoai-connect*` data in automated tests.
Use temporary deployment and user-home directories. Tests inject clocks,
processes, and service controls; they do not write the real LaunchAgents folder.

```sh
npm run typecheck
npm run build
node --test dist/inoai/test/heartbeat/*.test.js dist/inoai/test/agent-instance/runtime-home.test.js dist/inoai/test/connectors/sqlite/sqlite-operational-store.test.js
npm test
git diff --check
```

A temporary rendered plist can be checked
with `plutil -lint`. A short isolated foreground smoke test can verify a real
child start and SIGTERM shutdown with an injected temporary logger and fixture
configuration. It does not establish live database, Discord, or hourly recovery
acceptance. Record those limits and any environment-gated skips in the handoff.

## Runtime Behavior

All five runtimes share the same queue, archive, and safety rules. The [Anthropic API](#anthropic-api) and [OpenAI-compatible API](#openai-compatible-api) sections list where `anthropic-api` and `openai-compatible` differ:

- Turns run FIFO per Agent Session. When a runtime proves cross-session concurrency at startup (Codex and Claude probes), different threads run in parallel; otherwise, and always for OpenCode, all Turns share one global FIFO queue. `anthropic-api` and `openai-compatible` homes start in parallel mode without a probe. On `openai-compatible` homes, an open approval card holds only its own thread; other threads continue.
- Only Turns proven never to have started are retried (at most three attempts in total). An uncertain outcome is recorded and you are asked for a fresh request ([ADR 0002](docs/adr/0002-retry-only-proven-safe-runtime-turns.md)).
- A supported Codex command request shows its complete command and working directory in an owner-only Discord card. **Approve** accepts that one live request; **Reject** declines it. The card expires after 15 minutes. Missing, unsafe, network-specific, or broader permission requests still fail closed with a fixed notice to use local Codex ([ADR 0003](docs/adr/0003-fail-closed-on-unsafe-approval-previews.md)). SQLite stores a fixed summary and outcome, not the command or working directory. Claude and OpenCode prompts still fail closed and record only a denial count ([ADR 0007](docs/adr/0007-claude-matches-codex-fail-closed-approvals.md)). When the Turn still answers, inoai posts a short note that the agent skipped some tool calls that need approval and answered without them; for Claude, the note points to `CLAUDE_ALLOWED_TOOLS`. When the Turn does not answer, inoai posts the fixed notice to use local Claude or OpenCode for the blocked action. Neither message names the tools. The `approval_unsupported` Event detail records `turn=completed` or `turn=failed` and the denial count.
- On `openai-compatible` homes, every write, edit, and shell command in a chat Turn shows the exact change or command in an owner-only Discord card. **Approve** runs it once; **Reject** declines it. The card expires after 15 minutes. Unsafe or too-long previews fail closed with no card. SQLite stores only the fixed summary `Local tool approval (preview shown only in Discord)` and the outcome. Task Runs get no cards ([OpenAI-compatible API](#openai-compatible-api), [ADR 0033](docs/adr/0033-openai-compatible-runtime.md)).
- Each CLI's own settings, MCP servers, skills, sandbox, and permission rules apply unchanged to Turns; Memory Reviews run without them. For Claude, the CLI denies any action your settings do not already allow. A Claude home can add its own MCP servers on top, for chat Turns and Task Runs only ([Connections](#connections)).
- At startup, Codex and Claude run a concurrency probe; the Claude probe makes two short, tool-free `haiku` calls that count against your subscription usage. Startup logs which mode is active.
- Sign-in and usage failures post the runtime's own fixed notice, for example to run `codex login` or `claude /login`.
- `agent.md` is sent with every Turn, so edits apply from the next Turn, including in existing threads. On `anthropic-api` homes the edit arrives as a system message; see the Claude Sonnet 5 limitation in [Anthropic API](#anthropic-api). On `openai-compatible` homes every request starts with the current instructions.
- A chat thread bound to a different provider is not resumed; its notice offers `/inoai reset` or a new thread. Task runs instead move their Task's session to the active provider (ADR 0028). A session the CLI can no longer find fails closed with a notice to run `/inoai reset`, and is never silently recreated.

## Daily Memory Review

Once a day, inoai reviews each Agent Session's Messages since that Session's last review. A review writes one Recap and may add, update, or delete Memory ([ADR 0010](docs/adr/0010-memory-reviews-run-text-only-in-throwaway-sessions.md)).

What a review keeps:

- A new Memory needs an explicit request in one of your own Messages, such as "remember that…", "please note…", or "keep this in mind", or the same pattern in at least two earlier Recaps.
- Quoted, fenced, or inline-code text and agent replies never count as your request, and secret-like text is always dropped; the model is told to leave out one-off requests. Pasted text without quotes that contains a request like "Remember to…" cannot be told apart from your own request and may still count.
- Deleting a review-made Memory needs evidence: one of your Messages in the reviewed range or at least two earlier Recaps. Replacing one needs the same evidence as a new Memory.
- Reviews never change Manual Memory Entries. inoai checks every action the model proposes and drops the ones that fail.
- A preference, decision, or correction you state without "remember" becomes a Memory proposal. It needs your click before it becomes Memory ([Memory proposals](#memory-proposals)).

When it runs:

- After `MEMORY_REVIEW_TIME` (local `HH:MM`, sample `06:00`), the daily cycle runs at most once per local date, caught up at startup or after the machine wakes.
- `/inoai memory review` runs an extra cycle on request ([Memory commands](#memory-commands)). It does not replace the daily cycle.
- Chat comes first. A review starts only when no chat Message is waiting or being answered, and a new chat Message interrupts it without using a retry; after five interruptions in a day it waits for the next day's run.
- A failed review is retried after 1, 2, and 4 hours, then waits for the next day's run.
- `MEMORY_REVIEW_MAX_CHARS` sets how much text the model reads at a time; long ranges are split into chronological parts.

A review that adds, updates, or deletes Memory, or stores proposals, posts a summary to the status channel ([Memory proposals](#memory-proposals)). A quiet review posts nothing. Inspect Memory in the local UI, with `npm start -- memory list`, or with `/inoai memory list`. Recaps (`memory_reviews`), proposals (`memory_proposals`), and the non-secret `memory_review_cycle`, `memory_review_completed`, `memory_review_deferred`, and `memory_review_skipped` Events are in the runtime home's SQLite database.

Runtime support:

- **Claude**, **Anthropic API**, and **OpenAI-compatible API** homes review in V1.
- **Claude**: each review is a throwaway, text-only `claude -p` run in a temporary folder with no tools, no MCP servers, no saved session, `--safe-mode`, and a fixed inoai system prompt, so your `CLAUDE.md`, skills, plugins, hooks, and Claude memory are not used. A run that still reports tools, MCP servers, or memory paths fails. Reviews count against your Claude subscription usage.
- **Codex** review code is present but disabled. The 2026-10-03 probe against `codex-cli 0.159.3` saw 11 MCP startup notifications (6 `starting`, 5 `ready`) in the authenticated throwaway app-server session, so it did not prove MCP-free execution. No tool request or disposable-project file change occurred, but a correct-looking answer is insufficient to enable reviews; see [ADR 0011](docs/adr/0011-codex-memory-reviews-need-tool-free-proof.md).
- **Anthropic API**: each review is one streamed request with no tools, no history, and inoai's fixed review instructions as the system prompt. It uses the model's default effort; `ANTHROPIC_API_EFFORT` does not apply. Its reply is capped at 16,000 tokens, and it times out after 600 seconds with no stream event. A reply that is not plain text fails the review. Reviews are billed to the key's Console organization.
- **OpenAI-compatible API**: each review is one streamed request with no tools, no history, and inoai's fixed review instructions as the system message. `OPENAI_COMPATIBLE_REASONING_EFFORT` applies when set. Its reply is capped at the smaller of `OPENAI_COMPATIBLE_MAX_TOKENS` and 16,000 tokens, and it times out after 600 seconds with no stream event. A reply that is not plain text, holds tool calls, or does not end with `finish_reason: "stop"` fails the review. Reviews are billed to the endpoint's account.
- **OpenCode** reviews are not supported.

Codex and OpenCode homes record a `memory_review_skipped` Event and keep their review cursors, so no Messages are marked reviewed without a review.

A review sends archived Message text, current Memory, pending Memory proposals, and recent Recaps to the runtime's provider (Anthropic, for Claude and Anthropic API homes; the configured endpoint, for OpenAI-compatible API homes), with secret-like lines replaced by `[redacted: secret-like text]`. inoai stores only the Recap, accepted Memory, and accepted proposals, never the prompt or the model's raw reply.

### Memory proposals

A review may propose a Memory from a preference, a decision you confirmed, or a correction of the agent, also when you did not say "remember" ([ADR 0029](docs/adr/0029-owner-confirmed-memory-proposals-and-kinds.md)). An explicit "remember" request still saves directly.

- A proposal must cite at least one of your own Messages and pass the same length and secret checks as other Memory.
- A review stores at most 5 proposals. It skips text that matches an active Memory, a pending proposal, or a proposal you rejected before. Text is compared without letter case and extra spaces.
- The review prompt lists pending proposals and tells the model not to propose the same idea again, even in other words.
- After the review, inoai posts one summary to the status channel: the counts of added, updated, and deleted Memory, up to 10 changes, and the number of new proposals. One card per proposal follows.
- A card shows the text, the suggested kind (`core` or `topic`), and when it expires. **Confirm** saves the Memory with that kind. **Reject** discards it, and the same text is never proposed again. A later click changes nothing and shows the outcome.
- If an active Memory already has the same text, Confirm saves nothing new.
- A proposal expires 7 days after the review. Expiry runs at the start of each review cycle. A click on an expired card shows "Expired. Nothing was changed."
- A summary or card that fails to post is not retried. Its proposal stays pending without a card until it expires.
- Only the owner can click. Other users get a private refusal, and nothing changes.

### Memory in prompts

Each Memory is `core` or `topic`. Memory from before kinds existed is `topic`.

- **Core** Memory is included in every chat Turn and Task Run, oldest first, within 1,500 characters. A core Memory that does not fit is skipped. Add one with `npm start -- memory add --core "<text>"` or by confirming a core proposal.
- **Topic** Memory is included when it shares words with the current message, or for a Task Run with the Task title and instruction. It fills the rest of the 6,000-character context budget, best match first.
- Secret-like Memory is never included.
- A Task Run prompt starts with the Memory section, before the Task title.
- inoai records each included Memory in the `memory_uses` table: for a Turn when the runtime starts, and for a Task Run just before the runtime turn. A Turn or run that later fails keeps its rows. Usage records are not shown in Discord or the UI.

### Memory commands

These owner-only slash commands reply privately and work in any channel of the configured guild:

- `/inoai memory list` shows `#<id> <kind>: <body>` for each active Memory. A long body is cut to 80 characters. A body that looks like a secret shows as `[hidden: may contain a secret]`.
- `/inoai memory forget id:<n>` soft-deletes that Memory. An unknown or already forgotten ID gets "Memory not found."
- `/inoai memory review` runs a review cycle now. It replies with the number of Sessions it queued, or "found nothing new to review". It refuses while chat or a Task Run is active or a review is running; try again when it finishes. A failed cycle replies "Memory Review failed. Try again later." Codex and OpenCode homes reply that reviews are not supported. The cycle records a `memory_review_cycle` Event with detail `trigger=owner; date=<local date>; enqueued=<n>`. It does not count as the daily cycle.

The local CLI `memory add`, `memory add --core`, `memory list`, and `memory delete` commands work as before, also while the runtime runs. Memory kinds, proposals, and usage records exist only in SQLite; the PostgreSQL store treats every Memory as `topic`.

## Upgrading agent CLIs

Token and cost numbers depend on what each CLI reports. The adapters in `src/inoai/connectors/agent-runtime/` map them to one shared meaning. When a CLI version changes, recheck these points against a real Turn before you trust the numbers:

- **Claude** (`claude-runtime.ts`): the `result` event's `usage`. Input must still be `input_tokens` + `cache_creation_input_tokens`, with `cache_read_input_tokens` reported apart as cached input. `total_cost_usd` must still be cumulative for a resumed session; inoai keeps it only for a Turn that starts a new session.
- **Codex** (`codex-runtime.ts`): the `thread/tokenUsage/updated` notice. `total` must still be the thread's running total and `last` the last model call, so each new total equals the previous total plus `last`. `inputTokens` must still include `cachedInputTokens`, and `outputTokens` must include `reasoningOutputTokens`.
- **OpenCode** (`opencode-runtime.ts`): undocumented internals. Each `step_finish` event of `opencode run --format json --standalone` must still carry that step's own `tokens` and `cost`, with input excluding cache reads and writes and output excluding reasoning. Also recheck `--standalone` and the `opencode api --standalone GET /api/session/<id>` session check.

The `anthropic-api` runtime (`anthropic-api-runtime.ts`) reads the Messages API `usage` object and needs no CLI check. Input is `input_tokens` + `cache_creation_input_tokens`, `cache_read_input_tokens` is cached input, and usage is summed across `pause_turn` continuations and fallback attempts. It records no cost.

The `openai-compatible` runtime (`openai-compatible-runtime.ts`) reads the `usage` chunk that `stream_options.include_usage` requests and needs no CLI check. Input is `prompt_tokens`, output is `completion_tokens`, cached input is `prompt_tokens_details.cached_tokens`, and reasoning is `completion_tokens_details.reasoning_tokens`, each when present. Usage is summed across the Turn's requests. It records no cost. An endpoint that sends no usage chunk records no tokens.

After a check, run `npm test` and update the versions below. Usage mapping last verified with:

| CLI | Usage mapping verified | Installed on 2026-10-24 |
| --- | --- | --- |
| Claude Code | 2.1.309 | 2.1.310 (not rechecked) |
| Codex CLI | 0.163.0 | 0.163.0 |
| OpenCode | 2.0.26 | 2.0.26 |

## Development

During development, use the ignored repository-root `inoai-connect/` (or an existing `.inoai-connect/`) as the local runtime home. Tests must use disposable runtime homes in the system temporary directory and never touch real development data.

```bash
npm test
npm run typecheck
npm run build
```

For each phase, follow the feature workflow in [AGENTS.md](AGENTS.md): start a feature branch and use the repository's trinary skill (`trinary-agents`, `trinary-rapid`, or `trinary-tweak` in `.agents/skills/`) for the plan, review, and acceptance.

For the source layout and module boundaries, see
[docs/repository-structure.md](docs/repository-structure.md).
