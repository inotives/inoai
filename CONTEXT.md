# inoai

inoai connects a personal chat conversation to a coding-agent runtime (a locally signed-in CLI, the Anthropic API, or an OpenAI-compatible API), with durable local history, memory, and bounded background work.

## Language

**Chat Transport**:
The external messaging system that carries incoming user input and outgoing inoai responses.
_Avoid_: Channel, platform

**Conversation**:
One isolated chat context owned by a Chat Transport. In Discord v1, a Conversation is a thread.
_Avoid_: Channel, session

**User**:
An authorized person identified by a Chat Transport and workspace. V1 seeds only the owner; future family access adds active User records.
_Avoid_: Account, author

**Agent Runtime**:
The system that performs agent turns for inoai: a local CLI (Codex, Claude CLI, OpenCode, or Antigravity), the Anthropic Messages API (`anthropic-api`), or an OpenAI-compatible chat completions endpoint (`openai-compatible`).
_Avoid_: Model, bot

**Agent Instance**:
One independently configured inoai identity represented by a runtime home such as `inoai-connect*`, or an older hidden `.inoai-connect*` or `.robin-*` folder. It selects one Agent Runtime provider, one Discord bot configuration, one role-specific `agent.md`, and one agent-wide Memory/archive database.
_Avoid_: User, session, profile

**Agent Account**:
An external runtime or service identity that an Agent Instance may use, such as a provider login, Discord bot identity, or later trading connection. Account credentials and policies are distinct from an instance's role, archive, and operational state.
_Avoid_: Agent Instance, User

**Agent Session**:
The Agent Runtime's persisted context for one Conversation or Task.
_Avoid_: Conversation, thread

**Agent History**:
The stored messages of one `anthropic-api` or `openai-compatible` Agent Session, kept append-only in `agent_history` and replayed on every Turn. For `anthropic-api` they are the exact API content blocks (ADR 0030). For `openai-compatible` they include Local Tool arguments verbatim and masked Local Tool results (ADR 0033). The CLI runtimes keep their own session files instead. `/inoai reset` starts a new Agent Session; old Agent History stays and is never resent (ADR 0030).
_Avoid_: Archive, transcript

**Frozen Prompt**:
The system prompt (`agent.md` plus the enabled-skill index) and tool list stored in `agent_history_sessions` on an `anthropic-api` Agent Session's first Turn. Every later Turn resends it unchanged. A later instruction change is sent as a mid-conversation system message (ADR 0030). An `openai-compatible` Agent Session stores its first system prompt and tool list for audit only; every request uses the current instructions instead (ADR 0033).
_Avoid_: Profile, cached prompt

**Local Tool**:
A file or shell tool that inoai itself runs on the owner's machine for the `openai-compatible` Agent Runtime: `read_file`, `list_dir`, `search_files`, `write_file`, `edit_file`, or `run_shell`. Reads inside the project folder run without asking. In a chat Turn, a write, edit, or shell command runs only after the owner approves its Tool Approval card (ADR 0033). The tools of a CLI runtime and Anthropic-hosted web tools are not Local Tools.
_Avoid_: function, skill script, Connection

**Tool Policy**:
The Local Tool rules for one Turn: `chat` (reads run; changes need a Tool Approval), `task` (reads run; writes and edits only inside the Task Run's result folder; no shell), or `read-only` (reads only). A missing Tool Policy means `read-only` (ADR 0033).
_Avoid_: permission mode, sandbox

**Tool Approval**:
An owner-only Discord card for one Local Tool write, edit, or shell command. It shows the exact change or command, runs it at most once on **Approve**, and expires after 15 minutes. SQLite stores only a fixed summary and the outcome (ADR 0033).
_Avoid_: permission prompt, Codex command approval

**Turn**:
One persisted user instruction and the Agent Runtime response it produces.
_Avoid_: Message, task

**Task**:
A bounded, durable sequence of Agent Runtime iterations created from a short user goal. A Task is one-time or recurring; each Task owns its Conversation and Agent Session, and recurring Tasks run on a fixed interval.
_Avoid_: Job, workflow

**Task Run**:
One Agent Runtime iteration within a Task.
_Avoid_: Turn, schedule

**Memory**:
A reviewed, durable fact or preference supplied to relevant Agent Sessions.
_Avoid_: Transcript, message log

**Memory Review**:
A low-priority distillation of one Agent Session's newly archived Messages into a Recap and Memory actions.
_Avoid_: Summary, replay

**Recap**:
A timestamped summary of one Agent Session's archived Messages since that Session's prior Recap. After a reset, the ended Session and the new Session in the same Conversation are recapped separately.
_Avoid_: Memory, transcript

**Memory Signal**:
Either an explicit user request to remember something or a useful pattern repeated across Recaps. A Memory Signal may promote information into shared agent Memory.
_Avoid_: Every fact, summary

**Knowledge**:
External or shared information made available through indexing, retrieval, and provenance-aware sources. Knowledge is distinct from agent-maintained Memory and is not promoted automatically by retrieval alone.
_Avoid_: Memory, transcript

**Manual Memory Entry**:
An important Memory item created directly through inoai's local management CLI (`memory add`), without waiting for a Recap. The UI does not write Memory.
_Avoid_: Chat command, transcript item

**Memory Proposal**:
A Memory that a Memory Review suggests from an implicit owner preference, decision, or correction, without an explicit request. It becomes Memory only when the owner clicks Confirm on its status-channel card; it expires after 7 days (ADR 0029).
_Avoid_: Memory Signal, draft Memory

**Core Memory**:
A Memory of kind `core`: a standing rule included in every chat Turn and Task Run. Core Memories together use at most 1,500 characters of the prompt.
_Avoid_: Pinned Memory, profile

**Topic Memory**:
A Memory of kind `topic`: included only when it matches the current message or the Task title and instruction. Every Memory from before kinds existed is a Topic Memory.
_Avoid_: Relevant Memory, normal Memory

**Memory Use**:
An append-only record that one Memory was added to one chat Turn or Task Run prompt, stored in `memory_uses`.
_Avoid_: Memory hit, citation

**Analytics Sink**:
An optional external store that receives a one-way, redacted copy of an Agent Instance's local history for analysis. It is never the operational source of truth.
_Avoid_: Primary database, archive

**PostgreSQL Analytics Sink**:
The optional PostgreSQL destination for shared analytics across one or more Agent Instances. It may be local, containerized, or network-hosted, but it does not own live Conversations or Tasks.
_Avoid_: Operational database, scheduler store

**Operational Database**:
The durable coordination store that owns live Agent Instance state, Conversations, Tasks, scheduling state, and recoverable work.
_Avoid_: Analytics sink, archive copy

**Agent Schema**:
A PostgreSQL namespace used by retained advanced tools. The current runtime stores one Agent Instance's operational records in its local SQLite file.
_Avoid_: Runtime home, database

**Runtime Home Lock**:
A local, same-machine ownership marker for one Agent Instance runtime home. It
is a `0600` JSON record with the owning PID, macOS process start time, and a
release token. Startup may reclaim it only when process identity proves it is
stale; legacy or malformed records fail closed. It is a fast startup guard and
does not provide cross-machine ownership. Do not share a runtime home between machines.
_Avoid_: PostgreSQL lease, heartbeat

**PostgreSQL Lease**:
A database-backed ownership record for an Agent Instance that prevents duplicate
ownership across machines and is refreshed while the process is healthy. It
is retained for advanced PostgreSQL tooling only. It is not acquired by the current SQLite runtime.
_Avoid_: Runtime Home Lock, file lock

**Heartbeat Supervisor**:
An external process manager that starts one Agent Instance process, checks its
health on a fixed interval, and restarts it when the process or its ownership
state is unhealthy.
_Avoid_: Agent Runtime, Runtime Home Lock

**Heartbeat Setup**:
The owner-controlled deployment operation that installs, enables, starts, and
verifies one Heartbeat Supervisor for one Agent Instance. It is safe to repeat
for the same runtime home and does not create a second owner. It may stop its
own known service, but it fails closed for a live or unverifiable Runtime Home
Lock. Low-level LaunchAgent commands remain available for diagnostics and
manual control. Successful setup means the service, supervisor, child, and
lock ownership are confirmed within a bounded startup window; it does not mean
Discord or the hourly Heartbeat Check has completed.
If setup verification fails, the attempted service change is rolled back and
diagnostics are retained.
Because setup changes persistent service state, it requires an explicit target
runtime rather than choosing a default Agent Instance. It does not build source
code or install dependencies; the compiled deployment must already exist.
It validates the compiled entrypoint, target runtime, and lock ownership before
changing persistent service state.
Repeating setup for an already healthy service reconciles configuration without
an unnecessary restart or duplicate LaunchAgent. Configuration drift is
determined by comparing the exact target service's rendered plist.
Setup always enables automatic load and recovery; non-running or manually
controlled services use the lower-level LaunchAgent commands.
Its initial output is sanitized human-readable status; structured output is
deferred to the existing status extension point.
_Avoid_: Heartbeat Check, Agent Deployment

**Capability Boundary**:
A stable area of responsibility in the inoai system, such as Conversation,
Memory, Persistence, Runtime, Transport, or Platform. A Capability Boundary
groups behavior by the concept it serves and hides implementation details from
other boundaries.
_Avoid_: Utility bucket, service layer

**Platform**:
The capability that owns environment and process integration, including
configuration, runtime-home lifecycle, instance identity, and local application
launching. Platform concerns support capabilities but do not define their
business behavior.
_Avoid_: Infrastructure bucket, composition root

**Agent Profile**:
The canonical role and behavior description for one Agent Instance, stored as
`agent.md` in its deployed runtime home. It holds the owner's identity,
mission, style, and rules. inoai appends its own safety text, the enabled
skills, and the Equipped Role when it composes instructions.
_Avoid_: Agent Account, runtime configuration, skill

**Role**:
A Markdown working-mode overlay for an Agent Instance, stored as
`roles/<role-id>.md` in its runtime home. It has a name, a summary, an
Instructions section, and a Workflow section. A Role ranks below the Agent
Profile and inoai safety rules, and it never changes provider permissions. New
runtime homes get a role catalog converted from `github/awesome-copilot`
([ADR 0031](docs/adr/0031-equippable-roles.md)).
_Avoid_: persona, agent mode, Skill Package, user role (the `users.role` owner or family value)

**Equipped Role**:
The one Role an Agent Instance applies to every chat Turn and Task Run, or no
role. Only the owner equips or unequips it, from Discord, the CLI, or the UI.
SQLite records it in `role_equips`. A change applies from the next Turn and
keeps the agent session.
_Avoid_: active persona, session role

**Connection**:
An MCP server that one runtime home adds for its Agent Instance, listed by
name in `connections.json` with a tool allow list. Its secrets are `${NAME}`
references to the runtime home's `.env`. Chat Turns and Task Runs use it;
Memory Reviews never do. It works on Claude homes, from the next Turn
([ADR 0032](docs/adr/0032-external-app-connections.md)), and on `anthropic-api`
homes as a public https server fixed per thread
([ADR 0035](docs/adr/0035-connections-on-api-and-antigravity.md)). The owner's global
MCP servers are not Connections, and neither are SQLite connections.
_Avoid_: integration, connector, plugin

**Agent Deployment**:
The provisioning operation that creates or validates one Agent Instance's
runtime home, selects its Chat Transport and Agent Runtime, and prepares its
local operational database and profile.
_Avoid_: Agent Runtime, process start

**Deployment Wizard**:
The interactive user interface for Agent Deployment. It collects configuration,
verifies local capabilities, and reports the commands or artifacts needed to
start an Agent Instance.
_Avoid_: Agent Profile, setup script

**Skill Package**:
A provider-neutral, owner-installed capability package for one Agent Instance.
It contains human-readable instructions, a machine-readable manifest, and
optional local scripts or references. A Skill Package is trusted only after its
declared capabilities and content hash are approved in the runtime home.
_Avoid_: Agent Profile, provider plugin, arbitrary tool

**Skill Acquisition**:
The owner-controlled operation that downloads or stages a Skill Package into
one Agent Instance's runtime home. Acquisition makes a package available for
inspection but does not grant the Agent Runtime permission to use it.
_Avoid_: Skill Approval, installation by an agent

**Skill Approval**:
The owner-controlled decision that makes one acquired Skill Package eligible
for use by an Agent Runtime in one Agent Instance. Approval is tied to the
package identity, version, content, and declared capabilities.
_Avoid_: Skill Acquisition, automatic trust

**Skill Source**:
The non-secret locator and selected upstream identity used to acquire and
refresh one Skill Package. It is acquisition metadata, not an approval or a
runtime credential.
_Avoid_: Skill Approval, provider credential

**Heartbeat Check**:
One scheduled observation of an Agent Instance's child process, runtime-home
lock, and SQLite availability. A heartbeat check is operational telemetry and
does not itself imply a restart.
_Avoid_: Turn, health event, liveness decision

**Health Timeline**:
A rolling 24-hour view of scheduled Heartbeat Checks. It shows observed status
without interpolating missing observations; detailed sanitized status belongs
to the Health view rather than the timeline label.
_Avoid_: Sparkline, uptime guarantee, conversation timeline
