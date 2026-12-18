# inoai SQLite schema

This is the SQLite schema for the chat-to-agent bridge. Times are Unix seconds. External platform identifiers are `TEXT` to avoid JavaScript integer precision loss. Runtime startup applies new tables and indexes with idempotent `CREATE ... IF NOT EXISTS` statements, so existing runtime homes keep their rows while gaining the Task schema. Startup then adds any missing Task schedule columns with `ALTER TABLE tasks ADD COLUMN` in one immediate transaction. Fresh and existing homes get these columns the same way. The UI server never creates or migrates the database (ADR 0026).

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  transport TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'family' CHECK (role IN ('owner', 'family')),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL)),
  UNIQUE (transport, workspace_id, external_user_id)
);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  transport TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  parent_conversation_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  initiating_external_message_id TEXT NOT NULL,
  agent_provider TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  project_path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'ended', 'failed')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  ended_at INTEGER,
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

-- Reset may end a session and create another in the same external conversation.
CREATE UNIQUE INDEX one_active_session_per_conversation
  ON sessions(transport, workspace_id, conversation_id)
  WHERE state = 'active' AND deleted_at IS NULL;
CREATE UNIQUE INDEX unique_initiating_message
  ON sessions(transport, workspace_id, initiating_external_message_id);
CREATE UNIQUE INDEX unique_agent_session
  ON sessions(agent_provider, agent_session_id);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  transport TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  external_message_id TEXT,
  external_author_id TEXT,
  user_id INTEGER REFERENCES users(id),
  direction TEXT NOT NULL CHECK (direction IN ('user', 'agent')),
  body TEXT NOT NULL,
  reply_to_external_message_id TEXT,
  in_reply_to_message_id INTEGER REFERENCES messages(id),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'processing', 'completed', 'failed')),
  failure_detail TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  started_at INTEGER,
  runtime_started_at INTEGER,
  completed_at INTEGER,
  provisional_id TEXT UNIQUE,
  delivery_state TEXT CHECK (delivery_state IN ('pending', 'uncertain', 'confirmed', 'failed')),
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK (direction != 'user' OR external_message_id IS NOT NULL),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE UNIQUE INDEX unique_external_message
  ON messages(transport, workspace_id, external_message_id);

-- The global worker claims the oldest pending user message.
CREATE INDEX pending_user_messages
  ON messages(direction, state, id);
CREATE INDEX messages_by_session
  ON messages(session_id, id);

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  session_id INTEGER REFERENCES sessions(id),
  message_id INTEGER REFERENCES messages(id),
  event_type TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX events_by_session
  ON events(session_id, id);

CREATE TABLE approvals (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  runtime_approval_id TEXT NOT NULL UNIQUE,
  request_message_id INTEGER REFERENCES messages(id),
  resolution_message_id INTEGER REFERENCES messages(id),
  summary TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'failed')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX pending_approvals_by_session
  ON approvals(session_id, id)
  WHERE state = 'pending' AND deleted_at IS NULL;

CREATE TABLE memory_reviews (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  from_message_id INTEGER NOT NULL REFERENCES messages(id),
  through_message_id INTEGER NOT NULL REFERENCES messages(id),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT (unixepoch()),
  recap TEXT,
  failure_detail TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  started_at INTEGER,
  completed_at INTEGER,
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX due_memory_reviews
  ON memory_reviews(state, next_attempt_at, id);

CREATE TABLE memories (
  id INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  source_message_id INTEGER REFERENCES messages(id),
  created_by_user_id INTEGER REFERENCES users(id),
  review_id INTEGER REFERENCES memory_reviews(id),
  origin TEXT NOT NULL CHECK (origin IN ('manual', 'review')),
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'deleted')),
  kind TEXT NOT NULL DEFAULT 'topic' CHECK (kind IN ('core', 'topic')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX active_memories
  ON memories(state, id);

CREATE TABLE memory_proposals (
  id INTEGER PRIMARY KEY,
  body TEXT NOT NULL CHECK (length(trim(body)) > 0),
  normalized_body TEXT NOT NULL CHECK (length(normalized_body) > 0),
  kind TEXT NOT NULL DEFAULT 'topic' CHECK (kind IN ('core', 'topic')),
  review_id INTEGER NOT NULL REFERENCES memory_reviews(id),
  source_message_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(source_message_ids_json)),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'confirmed', 'rejected', 'expired')),
  card_message_id TEXT,
  expires_at INTEGER NOT NULL,
  answered_at INTEGER,
  created_memory_id INTEGER REFERENCES memories(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((state = 'pending' AND answered_at IS NULL) OR (state != 'pending' AND answered_at IS NOT NULL)),
  CHECK (created_memory_id IS NULL OR state = 'confirmed'),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX pending_memory_proposals
  ON memory_proposals(state, expires_at, id)
  WHERE deleted_at IS NULL;
CREATE INDEX memory_proposals_by_normalized_body
  ON memory_proposals(normalized_body, state)
  WHERE deleted_at IS NULL;

-- Append-only: triggers replace the soft-deletion columns.
CREATE TABLE memory_uses (
  id INTEGER PRIMARY KEY,
  memory_id INTEGER NOT NULL REFERENCES memories(id),
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  message_id INTEGER REFERENCES messages(id),
  task_run_id INTEGER REFERENCES task_runs(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  CHECK (message_id IS NOT NULL OR task_run_id IS NOT NULL)
);

CREATE INDEX memory_uses_by_memory
  ON memory_uses(memory_id, id);
CREATE TRIGGER memory_uses_no_update BEFORE UPDATE ON memory_uses
  BEGIN SELECT RAISE(ABORT, 'memory_uses is append-only'); END;
CREATE TRIGGER memory_uses_no_delete BEFORE DELETE ON memory_uses
  BEGIN SELECT RAISE(ABORT, 'memory_uses is append-only'); END;

-- Append-only: triggers replace the soft-deletion columns.
CREATE TABLE agent_history_sessions (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  agent_session_id TEXT NOT NULL,
  system_json TEXT NOT NULL,
  tools_json TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  UNIQUE (session_id, agent_session_id)
);

CREATE TRIGGER agent_history_sessions_no_update BEFORE UPDATE ON agent_history_sessions
  BEGIN SELECT RAISE(ABORT, 'agent_history_sessions is append-only'); END;
CREATE TRIGGER agent_history_sessions_no_delete BEFORE DELETE ON agent_history_sessions
  BEGIN SELECT RAISE(ABORT, 'agent_history_sessions is append-only'); END;

-- Append-only: triggers replace the soft-deletion columns.
CREATE TABLE agent_history (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  agent_session_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  model TEXT,
  content_json TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  UNIQUE (session_id, agent_session_id, ordinal)
);

CREATE TRIGGER agent_history_no_update BEFORE UPDATE ON agent_history
  BEGIN SELECT RAISE(ABORT, 'agent_history is append-only'); END;
CREATE TRIGGER agent_history_no_delete BEFORE DELETE ON agent_history
  BEGIN SELECT RAISE(ABORT, 'agent_history is append-only'); END;

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  goal TEXT NOT NULL CHECK (length(trim(goal)) > 0),
  task_type TEXT NOT NULL CHECK (task_type IN ('one_time', 'recurring')),
  interval_seconds INTEGER,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'paused', 'completed', 'cancelled')),
  conversation_id TEXT NOT NULL,
  session_id INTEGER NOT NULL UNIQUE REFERENCES sessions(id),
  next_due_at INTEGER,
  message_cursor INTEGER NOT NULL DEFAULT 0 CHECK (message_cursor >= 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((task_type = 'one_time' AND interval_seconds IS NULL) OR
    (task_type = 'recurring' AND interval_seconds > 0 AND interval_seconds % 3600 = 0)),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE INDEX due_tasks
  ON tasks(state, next_due_at, id)
  WHERE deleted_at IS NULL;

-- Task schedule columns. Startup adds each missing column. All are nullable and have no CHECK.
ALTER TABLE tasks ADD COLUMN title TEXT;          -- at most 100 characters; names the Task thread
ALTER TABLE tasks ADD COLUMN output_spec TEXT;    -- expected output, at most 2,000 characters
ALTER TABLE tasks ADD COLUMN timezone TEXT;       -- canonical IANA name, for example 'Asia/Singapore'
ALTER TABLE tasks ADD COLUMN schedule_kind TEXT;  -- 'once', 'interval', 'daily', 'days', 'weekly', or NULL (legacy)
ALTER TABLE tasks ADD COLUMN schedule_time TEXT;  -- 'HH:MM' local time for daily, days, and weekly
ALTER TABLE tasks ADD COLUMN schedule_days TEXT;  -- comma list such as 'mon,tue,wed' for days; one day for weekly
ALTER TABLE tasks ADD COLUMN ends_at INTEGER;     -- optional stop date
ALTER TABLE tasks ADD COLUMN max_runs INTEGER;    -- optional run limit

CREATE TABLE task_runs (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  state TEXT NOT NULL CHECK (state IN ('processing', 'completed', 'failed', 'cancelled')),
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  failure_detail TEXT CHECK (failure_detail IS NULL OR length(failure_detail) <= 500),
  artifact_paths_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(artifact_paths_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((state = 'processing' AND completed_at IS NULL) OR
    (state != 'processing' AND completed_at IS NOT NULL)),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE UNIQUE INDEX one_active_task_run
  ON task_runs(state)
  WHERE state = 'processing' AND deleted_at IS NULL;
CREATE INDEX task_runs_by_task
  ON task_runs(task_id, id)
  WHERE deleted_at IS NULL;

CREATE TABLE task_proposals (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  transport TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'edit', 'run', 'pause', 'resume', 'cancel')),
  task_id INTEGER REFERENCES tasks(id),
  spec_json TEXT CHECK (spec_json IS NULL OR json_valid(spec_json)),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'confirming', 'confirmed', 'cancelled', 'expired', 'failed')),
  expires_at INTEGER NOT NULL,
  card_message_id TEXT,
  card_closed_at INTEGER,
  resolved_at INTEGER,
  result_task_id INTEGER REFERENCES tasks(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((kind = 'create' AND task_id IS NULL) OR (kind != 'create' AND task_id IS NOT NULL)),
  CHECK ((kind IN ('create', 'edit') AND spec_json IS NOT NULL) OR
    (kind NOT IN ('create', 'edit') AND spec_json IS NULL)),
  CHECK ((state IN ('pending', 'confirming') AND resolved_at IS NULL) OR
    (state NOT IN ('pending', 'confirming') AND resolved_at IS NOT NULL)),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE UNIQUE INDEX one_pending_task_proposal_per_conversation
  ON task_proposals(transport, workspace_id, conversation_id)
  WHERE state = 'pending' AND deleted_at IS NULL;

CREATE TABLE role_equips (
  id INTEGER PRIMARY KEY,
  role_id TEXT NOT NULL CHECK (length(role_id) > 0),
  equipped_at INTEGER NOT NULL DEFAULT (unixepoch()),
  equipped_by TEXT NOT NULL,
  unequipped_at INTEGER,
  unequipped_by TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT NOT NULL DEFAULT 'system',
  deleted_at INTEGER,
  deleted_by TEXT,
  CHECK ((unequipped_at IS NULL AND unequipped_by IS NULL) OR (unequipped_at IS NOT NULL AND unequipped_by IS NOT NULL)),
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL))
);

CREATE UNIQUE INDEX one_equipped_role
  ON role_equips((unequipped_at IS NULL))
  WHERE unequipped_at IS NULL;
```

## Audit fields

Every persisted table has `created_at`, `created_by`, `updated_at`, `updated_by`, `deleted_at`, and `deleted_by`. Actor fields are normalized text such as `system`, `user:42`, `transport:discord`, or `agent:codex`; this supports automated and human actions without a second actor table. `deleted_at` and `deleted_by` form a soft-delete pair: records are not physically removed in V1, and ordinary queries exclude soft-deleted rows. Soft-deleted records are hidden with no restore action in V1.

The append-only tables `memory_uses`, `agent_history_sessions`, and `agent_history` are the exceptions. They have only `created_at` and `created_by`. Their rows are never updated or deleted: each table's `<table>_no_update` and `<table>_no_delete` triggers abort any `UPDATE` or `DELETE`.

## How the tables work

- A transport-specific start action creates one `sessions` row and one initial `messages` row. `agent_provider` and `agent_session_id` identify the selected CLI runtime session; `conversation_id` is the transport conversation boundary (a Discord thread in v1).
- `agent_session_id` starts as a `pending:<external message id>` placeholder until the runtime creates its session. Codex and Claude return their final ID at creation. OpenCode only assigns its `ses_…` ID after the first Turn starts, so its adapter binds an `inoai-new:<uuid>` placeholder and the first streamed event with a session ID triggers a conditional update to the real ID (only while the row is active, not soft-deleted, and still holds that placeholder; audited as `runtime:opencode`). An `inoai-new:` placeholder that survives a restart means no OpenCode session was ever observed; the next Turn fails closed with the `/inoai reset` notice.
- `users` is the transport-scoped allowlist. Startup upserts the configured owner as its first active `owner` record; V1 creates no other active User records.
- Every eligible conversation message is inserted into `messages` before it is processed and references its User. The worker claims the oldest `user`/`pending` row. Agent responses are stored as `agent` rows, one per transport message chunk, linked by `in_reply_to_message_id`.
- Phase 5 persists each agent response chunk before Discord delivery. An unsent chunk has a local `provisional_id` and a null `external_message_id`; the latter is filled only after Discord confirms delivery. `delivery_state` moves from `pending` to `uncertain` before send, then to `confirmed` or known `failed` when the outcome is known. A chunk left `uncertain` after restart is never resent automatically; the archived body remains available locally. Legacy agent Messages with an already-known external ID migrate as `confirmed`.
- `events` stores health checks, connection changes, session lifecycle events, and errors. Its `session_id` is nullable so `inoai is online` can be recorded without a conversation.
- A `memory_reviews` row is a timestamped recap entry. It records the source range since that Agent Session's last completed recap, its concise recap text, and any Memory actions. Only normal chat work runs ahead of it.
- Daily scheduling uses Events rather than new tables: one daily `memory_review_cycle` Event per local date (detail `date=<local date>; enqueued=<n>`), `memory_review_deferred` when chat preempts a review (five per review per day at most), and `memory_review_skipped` for a runtime without review support. `/inoai memory review` adds an owner-requested `memory_review_cycle` Event with detail `trigger=owner; date=<local date>; enqueued=<n>`. Only a detail that starts with `date=` counts as the daily cycle, so a date can have several cycle Events. Reviews may update or delete only `origin = review` Memory; dropped actions are recorded as non-secret `ignored` outcomes.
- `memories` contains durable Manual Memory Entries and reviewed entries in one agent-wide shared namespace. A Manual Memory Entry identifies its owner User when available; a reviewed entry identifies its source Message and Recap. `origin` is provenance for retrieval: all active Memory is retrieved the same way, but Memory Reviews may change only `origin = review` entries. Soft-delete changes state without removing history. `kind` is `core` or `topic`; see [Memory proposals and uses](#memory-proposals-and-uses).
- `memory_proposals` holds a Memory that a review proposed from an implicit signal, until the owner confirms or rejects it on its status-channel card (ADR 0029). It never changes `memories` by itself.
- `memory_uses` records each Memory added to a chat Turn or Task Run prompt. It is append-only.
- `agent_history_sessions` and `agent_history` hold the conversation that the `anthropic-api` and `openai-compatible` runtimes resend on each Turn. They are append-only. See [Agent history](#agent-history).
- `tasks` binds one bounded goal to its Conversation and Agent Session. `goal` holds the instruction. A legacy Task (`schedule_kind` NULL, created by `/inoai task create`) keeps its earlier behaviour: a one-time Task has no interval or automatic due time, and a recurring interval uses whole hours stored as seconds, with the first due time one interval after creation. A scheduled Task (`schedule_kind` set) follows the rules in [Task schedules](#task-schedules). The cursor is the newest archived message consumed by the Task.
- `task_runs` records one Agent Runtime iteration and output paths relative to the runtime home, under `results/<task-id>/<run-id>/`. The files remain outside SQLite but inside the runtime home. A completed run's `artifact_paths_json` includes `result.md`. The partial unique index permits only one active run in an Agent Instance database. Failure details are capped at 500 characters and credential-shaped values are redacted. Startup marks interrupted runs failed without retrying them. `start()` runs this recovery (`recoverTaskRuns`) after it takes the Runtime Home Lock and bootstraps the owner; `openDatabase` no longer does. Recovery returns the runs it failed, and `start()` writes their `result.md` (see [Result file](#result-file)). It sets a legacy recurring Task's next due time one interval after recovery, and a scheduled Task's next run from the schedule.
- `task_proposals` holds a Task create, edit, or management action that the agent proposed in chat, until the owner confirms or cancels it on its Discord card (ADR 0027). It never changes `tasks` by itself. See [Chat-proposed Tasks](#chat-proposed-tasks).
- `role_equips` holds one row per role equip. The open row (`unequipped_at` NULL) is the Agent Instance's equipped role. See [Role equips](#role-equips).
- `approvals` holds one row per owner approval card. It stores only a fixed summary and the outcome, never the previewed command, path, or diff. The card message is archived in `messages` with a fixed body and linked by `request_message_id`. Two kinds exist:

  | Runtime | `summary` | Card body in `messages` | Actor |
  | --- | --- | --- | --- |
  | Codex command approval (ADR 0003) | `Codex command approval (preview shown only in Discord)` | `Codex command approval card` | `runtime:codex` |
  | `openai-compatible` Tool Approval (ADR 0033) | `Local tool approval (preview shown only in Discord)` | `Local tool approval card` | `runtime:openai-compatible` |

  `openDatabase` runs approval recovery. It marks every `pending` row `failed` and records `approval_failed_restart` for a row with a known summary, or `legacy_approval_failed` for any other row. It redacts other summaries and linked agent-authored card bodies to `Legacy approval request redacted`, without changing user-authored Messages. The old card is then edited to `A saved approval could not be resumed after restart. This card cannot approve anything. Please make a fresh request.` A pending row therefore stays pending across shutdown until the next start. Because `openDatabase` writes, inspect a live or stopped home's SQLite file read-only. Live maintenance treats resolved rows with a known summary and card body as clean; a `pending` row blocks it, as a `processing` user Message does. Saved approval data is never authority to answer or replay a lost runtime request (ADR 0001).

## Task schedules

The shared module `src/inoai/tasks/schedule.ts` validates Task schedules and computes the next run. The agent and the UI server both use it. Every scheduled Task stores `timezone`, and all clock times use that time zone.

| Schedule | `task_type` | `interval_seconds` | Other columns | First run |
| --- | --- | --- | --- | --- |
| `once`, now | `one_time` | NULL | none | creation time |
| `once`, at a time | `one_time` | NULL | none | that time |
| `interval`, every N hours | `recurring` | N × 3600 (N ≥ 1, whole) | none | one interval after creation |
| `daily` | `recurring` | 86400 | `schedule_time` | next `HH:MM` |
| `days` | `recurring` | 86400 | `schedule_time`, `schedule_days` (comma list, `mon`…`sun` order) | next `HH:MM` on a listed day |
| `weekly` | `recurring` | 86400 | `schedule_time`, `schedule_days` (one day) | next `HH:MM` on that day |

- Clock kinds (`daily`, `days`, `weekly`) are stored as recurring Tasks with 86400 seconds, so the existing CHECK holds. Next-run computation uses `schedule_time`, `schedule_days`, and `timezone`, not the interval.
- A scheduled one-time Task stores its run time in `next_due_at`. A legacy one-time Task still cannot have a `next_due_at`.
- `ends_at` and `max_runs` apply only to repeating kinds. `once` rejects them.

Next-run rules for a scheduled Task:

- The scheduler starts any active Task whose `next_due_at` is at or before now, one run at a time, at startup and about once per minute.
- When a run ends, the next run is computed from the end time and the number of `completed` and `failed` runs so far. This applies to completed, failed, and restart-interrupted runs. A Task paused during its run stays paused.
- A clock kind runs at the first local `schedule_time` strictly after that time, on an allowed day. After downtime, an overdue Task runs once; missed slots are not replayed.
- An `interval` Task runs N elapsed hours after the run ends.
- Daylight saving time: a skipped local time runs at the first valid instant after the gap. For example, 02:30 on New York's spring-forward day runs at 03:00 EDT. A repeated local time runs once, at its earlier instant.
- Stop conditions: when the run count reaches `max_runs`, or the next run would be after `ends_at`, the Task becomes `completed` and `next_due_at` becomes NULL. A run exactly at `ends_at` is allowed. A `once` Task completes after its run.
- Failed and interrupted runs count toward `max_runs`, and the Task moves to its next slot. A scheduled one-time Task whose only run fails ends `completed`.
- Run now sets `next_due_at` to now, and the run counts toward `max_runs`. For a clock kind it is an extra run: the next clock slot still runs, even a few minutes later. For `interval`, the next run is N hours after the Run now run ends. For `once` at a time, Run now replaces the stored run time: that run is the Task's one run, and the Task then completes.
- Resume recalculates the next run from now. It completes the Task when a stop condition is already reached.
- A UI edit replaces the spec and recalculates the next run from now with the runs so far. Editing a legacy Task from the UI writes its schedule columns, so it becomes a scheduled Task.
- A row with invalid schedule columns completes after its next run, recovery, or resume.

Legacy rows (`schedule_kind` NULL) keep the earlier rules: a one-time Task waits for `/inoai task run`, and a recurring Task is next due one interval after a run ends.

### UI-created Tasks

The UI server creates a placeholder `sessions` row and the Task in one immediate transaction, with actor `ui:owner` (ADR 0026). It copies `user_id`, `transport`, `workspace_id`, `agent_provider`, and `project_path` from the most recent session of an owner User. The placeholder values satisfy the unique session indexes:

- `conversation_id` and `initiating_external_message_id`: `pending:ui:<uuid>`; the Task's `conversation_id` has the same value;
- `parent_conversation_id`: `pending:ui`;
- `agent_session_id`: `pending:task:<uuid>`; the first run replaces it when it starts the Agent Session.

A run of any Task may also move the Task's Session to another provider; see [Task Session provider switch](#task-session-provider-switch).

When `DISCORD_TASK_CHANNEL_ID` is unset, a run of a UI-created Task whose `conversation_id` starts with `pending:ui:` makes no Discord calls. A run that has no thread posts no report. When `DISCORD_TASK_CHANNEL_ID` is set, the first run posts a starter message in that channel and opens a thread named after the title. `bindTaskConversation` then updates, in one immediate transaction, `tasks.conversation_id` and the session's `conversation_id`, `parent_conversation_id` (the task channel), and `initiating_external_message_id` (the starter). Each update is guarded on the old `pending:ui:` value and must change exactly one row; otherwise the transaction rolls back. If thread creation fails, the agent deletes the starter and thread when it can, records a `task_thread_failed` Event with detail `task=<id>; run=<id>`, and continues the run without a thread. The IDs stay pending, and the next run tries again.

### Chat-proposed Tasks

An owner turn in a normal conversation may end with an `inoai-task` block (ADR 0027). The conversation worker removes the block before it calls `archiveResponseChunks`, so the raw JSON is never archived or sent. A valid block creates one `task_proposals` row with `expires_at` 24 hours ahead and actor `discord:owner`.

Columns:

- `session_id`, `transport`, `workspace_id`, `conversation_id`: the conversation where the owner asked. The Session must be active in that conversation when the row is created.
- `kind`: `create`, `edit`, `run`, `pause`, `resume`, or `cancel`. `task_id` is NULL only for `create`.
- `spec_json`: the normalized Task spec, required for `create` and `edit` and NULL for the others. It holds the full text; the card shows a cut copy.
- `card_message_id`: the Discord card. It can be written only while the row is `pending`, and it is kept after the proposal resolves.
- `card_closed_at`: when inoai edited the card of a resolved proposal to remove its buttons. NULL while the card still has buttons.
- `resolved_at`: NULL while `pending` or `confirming`; set for every other state.
- `result_task_id`: the Task that a confirmed `create` made. NULL for every other outcome.

States and moves:

| From | To | When | Actor |
| --- | --- | --- | --- |
| (new) | `pending` | A valid owner block. | `discord:owner` |
| `pending` | `confirming` | The first Create or Confirm click, while unexpired and the Session is active. | `discord:owner` |
| `confirming` | `confirmed` or `failed` | The action ends. | `discord:owner` |
| `pending` | `cancelled` | A Cancel click. | `discord:owner` |
| `pending` | `expired` | 24 hours, replacement, reset, or an inactive Session at claim. | `system` |
| `pending` | `failed` | The card send failed. | `transport:discord` |
| `confirming` | `failed` | Startup: the process stopped during the action. | `system` |

Rules:

- Every move is one immediate transaction guarded on the old state, so each proposal resolves exactly once. A pending row whose `expires_at` is at or before now becomes `expired` instead of `confirming` or `cancelled`.
- `one_pending_task_proposal_per_conversation` allows one pending row per conversation. `createTaskProposal` expires the earlier pending row in the same transaction before it inserts.
- `resetSession` expires the Session's pending rows in its own transaction. If the archive step finds the turn already ended after a proposal was stored, the worker expires that Session's pending rows.
- Startup (`recoverTaskProposals`) moves `confirming` rows to `failed` and expires overdue `pending` rows. While running, a sweep expires overdue rows every 60 seconds.
- Startup rebuilds a `task_proposals` table from before `confirming` existed, copying every row (as `messages` migration does).
- Rows are never physically deleted.

Events. Details hold ids, kinds, and reason codes only, never spec text:

| Event | Detail |
| --- | --- |
| `task_proposal_created` | `proposal=<id>; kind=<kind>; task=<id or new>` |
| `task_proposal_rejected` | `reason=<code>` with optional `; fields=<a,b>`. Codes: `invalid_json`, `unknown_action`, `invalid_task`, `task_not_found`, `invalid_fields`, `store_failed`. No row is written. |
| `task_proposal_confirmed` | `proposal=<id>; kind=<kind>; task=<id>`. A confirmed `create` names its new Task. |
| `task_proposal_cancelled` | `proposal=<id>; kind=<kind>; task=<id or new>` |
| `task_proposal_expired` | `proposal=<id>; kind=<kind>; task=<id or new>; reason=<code>`. Codes: `overdue`, `replaced`, `reset`, `session_inactive`. |
| `task_proposal_failed` | `proposal=<id>; kind=<kind>; task=<id or new>; reason=<code>`. Codes: `card_known_pre_send_failure`, `card_uncertain_after_send_attempt`, `restart`, `invalid_spec`, `not_found`, `not_editable`, `running`, `no_run_left`, `state`, `busy`, `unavailable`, `store_failed`, `thread_failed`, `error`. |

The created and rejected Events are best effort. The confirmed, cancelled, expired, and failed Events are written in the same transaction as the state change. The card's failure text is read from the `task_proposal_failed` reason.

A confirmed `create` makes its Task with `created_by='discord:owner'`. A confirmed edit, pause, or resume updates the Task as `discord:owner`. A confirmed run now or cancel uses the Task runner, with its own actors, as `/inoai task run` and `/inoai task cancel` do. Without `DISCORD_TASK_CHANNEL_ID`, it creates a Session with `agent_session_id` `pending:task:<thread id>` for a new thread in the conversation's parent channel. With the task channel set, it creates the same `pending:ui:` placeholder Session as a UI-created Task, and the first run binds the thread.

### Task Session provider switch

A Task Run follows the runtime home's `AGENT_PROVIDER` (ADR 0028). When a run starts and its Task's Session is `active`, not deleted, and bound to another provider, `switchTaskSessionProvider` changes the Session in one immediate transaction with actor `task-runtime`:

- It sets `agent_provider` to the active provider, `agent_session_id` to `pending:task:switch:<uuid>`, `updated_at`, and `updated_by`. No row is deleted.
- The `UPDATE` is guarded on the Session id, the old provider, the old `agent_session_id`, `state='active'`, and `deleted_at IS NULL`. When it matches no row, for example because another run start switched first, nothing changes and the run re-reads the Session.
- It records a `task_provider_switched` Event on the Session with detail `task=<task id>; run=<run id>; from=<old provider>; agent_session=<old Agent Session ID>`.

The run then starts a fresh Agent Session on the `pending:` id. Carryover detection parses the run id from the latest `task_provider_switched` detail, so the detail format must not change. A run gets carryover until a run of the Task with an id at or after the switching run completes. A Session that is not `active` is not switched; the run fails with "Task Agent Session unavailable". Chat Sessions are never switched.

### Result file

The agent writes `results/<task-id>/<run-id>/result.md` for every completed and failed run whose run folder was created. This includes runs interrupted by shutdown. It also writes one for every cancelled run and every run failed by startup recovery; for these it creates a missing `results/`, Task folder, or run folder one level at a time, with the same checks at each level:

- A cancelled run gets `State: cancelled` and a `## Cancellation` section ("Cancelled by the owner.") in place of the answer. SQLite decides: when a cancel lands after the completed `result.md` was written but before the run completed in SQLite, the file is rewritten as cancelled.
- A run failed by startup recovery gets `State: failed` with the failure "Interrupted by restart". Its end time is the recovery time.

When one of these writes fails, for example because a folder is unsafe, the run gets no `result.md` and its SQLite state stays as is. For a recovered run, startup logs `Task Run #<id> result.md write failed: <message>` and continues.

These runs get no `result.md`: a run that fails before its folder exists (for example "Task unavailable" or an unsafe `results/` or Task directory), and a run whose `result.md` path is an unsafe link. The file contains:

- a heading with the title, or `Task #<id>`;
- the Task and Run IDs, the state, and the ISO start and end times;
- the instruction and the expected output (`Not set.` when empty);
- the full answer, for a failed run a safe failure reason only, or for a cancelled run the cancellation note;
- the list of other files in the run folder.

`results/`, the Task folder, and the run folder must be real directories inside `results/`. The agent opens `result.md` with `O_NOFOLLOW` and writes it only when it is a regular file with one link, so a planted symlink or hard link fails the run instead. `result.md` is not uploaded to Discord and is not listed in the Discord report.

The UI reads `result.md` for the newest 20 runs of each listed Task, in `/api/ui-data` `taskRuns`. It applies the same folder and link checks, refuses files over 64 KB or with NUL bytes, redacts credential-shaped text, and returns at most 4 MB of result text per response. A run in progress shows "Run in progress".

## Memory proposals and uses

These tables and `memories.kind` exist only in SQLite (ADR 0029). The PostgreSQL store reads every Memory as `topic` and stores no proposals or uses.

Startup adds `memories.kind` to an older database (`migrateMemories`) with default `topic`, so existing Memories become `topic`. The new tables use `CREATE TABLE IF NOT EXISTS`. A live maintenance connection refuses a database whose `memories` table has no `kind` column.

### Memory kinds

- A `core` Memory is included in every chat Turn and Task Run prompt, oldest first, within 1,500 characters. A core Memory that does not fit is skipped.
- A `topic` Memory is included when it shares a word with the query text: the current message for a Turn, or the Task title and instruction for a Task Run. Topic Memories fill the rest of the 6,000-character context budget, best match first.
- Secret-like Memories are never included. `memory add --core` creates a `core` Manual Memory Entry; other adds create `topic`.

### Memory proposals

The review's `propose` action creates `memory_proposals` rows inside the review commit transaction (`storeReviewProposals`), with actor `memory-review`. A stale-range commit stores none.

Columns:

- `body`: the proposed text, at most 500 characters, with no secret-like text. `normalized_body` is the lower-cased, trimmed text with inner whitespace collapsed (`normalizeMemoryBody`). Duplicate and rejection checks compare it.
- `kind`: the kind the review suggested. Confirm uses it unchanged.
- `review_id`: the review that proposed it. Required.
- `source_message_ids_json`: the cited owner Message ids. Only owner Messages in the reviewed range are kept.
- `card_message_id`: the Discord card in the status channel. It can be written only while the row is `pending`. It stays NULL when the card post failed.
- `expires_at`: 7 days after the review commit.
- `answered_at`: NULL while `pending`; set for every other state.
- `created_memory_id`: the Memory a confirm created. NULL for every other outcome, also for a confirm whose text already matched an active Memory.

A review skips a proposal, with an `ignored` reason, when its normalized text matches an active Memory (`duplicate_memory`), a pending unexpired proposal (`duplicate_proposal`), or a rejected proposal (`rejected_proposal`), or when 5 proposals are already stored for the review (`too_many_proposals`). A proposal that cites no owner Message is ignored as `no_owner_source`. The `memory_review_completed` Event detail ends in `; proposed=<n>` when the review stored at least one proposal.

States and moves:

| From | To | When | Actor |
| --- | --- | --- | --- |
| (new) | `pending` | The review commit stores a valid proposal. | `memory-review` |
| `pending` | `confirmed` | An owner Confirm click before `expires_at`. The Memory is created in the same transaction. | `discord:owner` |
| `pending` | `rejected` | An owner Reject click before `expires_at`. | `discord:owner` |
| `pending` | `expired` | A review cycle starts after `expires_at`. | `memory-review-scheduler` |
| `pending` | `expired` | A click after `expires_at`. | `system` |

Rules:

- Every move is guarded on `state = 'pending'`, so each proposal is answered exactly once. A click on an answered or expired proposal changes nothing.
- A confirm creates a `memories` row with the proposal's `kind`, `origin = 'review'`, its `review_id`, the first source Message as `source_message_id`, and `created_by = 'discord:owner'`.
- A rejected `normalized_body` is never proposed again.
- Rows are never physically deleted.

### Memory uses

A `memory_uses` row records one Memory added to one prompt:

- A chat Turn writes `session_id`, `message_id`, and NULL `task_run_id`, with actor `conversation-worker`. The rows are written after `markRuntimeStarted` succeeds. A Turn cancelled before that writes none; a Turn that later fails keeps its rows.
- A Task Run writes `session_id`, `task_run_id`, and NULL `message_id`, with actor `task-runtime`. The rows are written just before the runtime turn, after the cancellation check. A run that later fails keeps its rows.
- The CHECK requires `message_id` or `task_run_id`.
- One batch is one transaction. The write is best effort: a failed write is dropped and never fails the Turn or the run.
- Triggers reject every `UPDATE` and `DELETE`. Soft-deleting a Memory leaves its use rows unchanged.

## Role equips

`role_equips` and the `role_applied` Event exist only in SQLite (IP-0008). The PostgreSQL store has no role methods.

Startup creates the table and its index in a fresh or older database (`migrateRoleEquips`, `CREATE ... IF NOT EXISTS`). They are not part of the initial schema list that live maintenance checks, so a live maintenance connection still accepts a database that has not run this migration. Role reads and writes on such a database are handled by their callers.

- `role_id` is the role file name without `.md`. The store does not validate role ids or role files; callers do.
- `equipped_at` and `equipped_by` record the equip. `unequipped_at` and `unequipped_by` are both NULL while the row is open and both set when it closes.
- The partial unique index `one_equipped_role` allows at most one row with `unequipped_at IS NULL`. No open row means no role is equipped (the base Agent Profile only).
- Rows are never physically deleted. Unequip and replacement only close the open row.

Store methods (optional on the store port, like Memory proposals):

| Method | Result | Writes |
| --- | --- | --- |
| `getEquippedRole()` | The open row, or `null` when no role is equipped. | None. |
| `equipRole(roleId, actor)` | `{ changed, previous, current }`. `previous` is the open row before the call, or `null`. | None when `roleId` is already equipped (`changed: false`). Otherwise one `BEGIN IMMEDIATE` transaction closes the open row, if any, and inserts the new row. |
| `unequipRole(actor)` | `{ changed, previous }`. | None when no role is equipped (`changed: false`). Otherwise closes the open row. |
| `lastAppliedRole(sessionId)` | `undefined` when the Session has no `role_applied` Event; `{ roleId: null }` when it last applied no role; otherwise `{ roleId }`. | None. |
| `recordRoleApplied(sessionId, roleId, actor)` | The new Event. | One `role_applied` Event. |

An equip or unequip sets `equipped_by` or `unequipped_by`, plus the matching `created_by` or `updated_by`, to the caller's actor: `cli:owner`, `discord:owner`, or `ui:owner`.

A `role_applied` Event records the role a Session last applied. Its `session_id` is the Session, `message_id` is NULL, and `detail` is `role=<role id>` or `role=none` for no role. The latest such Event for the Session is the Session's applied role. The conversation worker writes it with actor `conversation-worker`, and the Task Run executor with actor `task-runtime`.

## Connection status events

Connections (IP-0009, [ADR 0032](adr/0032-external-app-connections.md)) add no table. They use the `events` table:

- `connection_status`: one Event per connection per Turn that called the runtime with connections. `detail` is `name=<connection name> status=<connected|failed|needs_auth|unknown>` and nothing else. `message_id` is the chat message, or NULL for a Task Run. Actors: `conversation-worker` and `task-runtime`. The write is best effort.
- `turn_failed` with `detail` `reason=connections_invalid`: a Turn or Task Run that failed before the runtime started because `connections.json` could not be used.
- `turn_failed` with `detail` `reason=connections_changed` (chat: `reason=connections_changed; attempts=1`): on an `anthropic-api` home, a connection frozen with the Agent Session is no longer in `connections.json` ([ADR 0035](adr/0035-connections-on-api-and-antigravity.md)). Only `/inoai reset` recovers.
- On `anthropic-api` homes, `connection_status` Events are recorded for the thread's frozen connections only.

The SQLite store method `latestConnectionStatuses(names)` returns the newest `connection_status` value for each name; a name with no Event is left out. `/inoai status` and the UI read model use it. The PostgreSQL store writes the same Events but has no such method, so `/inoai status` shows `status unknown` there.

## Agent history

The `anthropic-api` and `openai-compatible` runtimes keep their conversations in SQLite, because their APIs have no server-side session. Both tables are keyed by (`session_id`, `agent_session_id`). They are not part of `/api/ui-data`.

- An `agent_history_sessions` row holds the system prompt (`system_json`) and the tool list (`tools_json`) frozen on the Agent Session's first Turn, and the `model` that froze them. The first stored row wins; a later read returns it unchanged. `anthropic-api` resends it on every Turn; its `tools_json` also holds one `mcp_toolset` per connection frozen on that Turn (name and allow config only, never a URL or token; [ADR 0035](adr/0035-connections-on-api-and-antigravity.md)). `openai-compatible` keeps it for audit only and always sends the current instructions.
- An `agent_history` row holds one message. `ordinal` starts at 0 and orders the Agent Session's rows. `role` is `user`, `assistant`, or `system`. `model` is the model that produced an `assistant` row and may be NULL. The format of `content_json` depends on the provider:
  - `anthropic-api`: the content blocks exactly as sent or returned. Filtering happens on replay, not on write.
  - `openai-compatible`: a `user` row holds the user message's content string (the full composed prompt). An `assistant` row holds a JSON array of every message the Turn produced, in order: assistant messages (with any `tool_calls`, without `reasoning_content`), `tool` result messages, and any fixed stub such as `[Turn stopped: step limit]` or `[Turn cancelled]`. Replay expands the array back into messages, so no `tool` role is stored and the `role` CHECK is unchanged.
- **Secrets exception (`openai-compatible`).** Tool arguments are stored verbatim: approved commands, paths, and full write contents. Tool results are stored as the model saw them, with only value-shaped secrets (`secretValue`) masked as `[redacted]`. Other secrets in those texts are stored. inoai's own configuration handling never writes the API key here. `secretValue` covers the provider key shapes in ADR 0033 "Masking", including NIM `nvapi-…` keys. When an approved shell command or a file read prints a key in another shape, it is stored verbatim (ADR 0033).
- One Turn's rows are appended in one transaction, after the Agent Session's last `ordinal`. A failed row writes nothing. On `openai-compatible`, a Turn that fails, is cancelled, or stops before any tool round writes nothing; a Turn that stops or is cancelled after tool rounds writes what ran plus a stub.
- Triggers reject every `UPDATE` and `DELETE`. `/inoai reset` starts a new `agent_session_id`; the old rows stay and are never resent.
- The PostgreSQL store has no agent history.

## Worker rules

The Phase 5 queue durably sets `runtime_started_at` before invoking the Agent Runtime. On restart, stale `processing` user Messages without that boundary return to `pending`; post-boundary Messages fail closed with an uncertain-outcome detail, without dropping their Session binding or replaying the turn (ADR 0002). Stale `memory_reviews` still return to `pending`. A Session processes inbound Messages FIFO, with at most one `processing` Message for that Session. Different Sessions may run independently once the Codex runtime has passed the concurrent-session check; otherwise the worker falls back to one global queue. Process a due `memory_reviews` row only when no user row is pending or processing.

`archiveResponseChunks` accepts an empty list. It then completes the turn with no `agent` row. The worker uses this for a reply that held only an `inoai-task` block. A blank chunk still throws, and a blank answer with no block still fails with `empty_answer`.

Reset ends the active Session and atomically fails its still-pending and processing inbound Messages plus unsent response chunks. It also expires the Session's pending `task_proposals` rows. The archived rows and the ended Session's Agent Session ID remain for audit; a later Message may create a new active Session in the same Conversation.

Task Run claims use an immediate transaction. The database index prevents a second processing Task Run in the same Agent Instance. Completion, failure, cancellation, and startup recovery set `completed_at` and update audit fields. Pause prevents new claims but lets an active run finish. `/inoai task cancel` marks an active run cancelled and ends the Task. A UI cancel ends the Task but lets an active run finish and record its result (ADR 0026). Normal Task and Task Run reads exclude soft-deleted rows.

Use a transaction when claiming work (`pending` to `processing`) and when finalizing a response plus its inbound message. The claim must reject a Message if another Message for its Session is already `processing`. A failed Recap retries up to three times later that day, with a one-hour initial delay and exponential backoff. After that it remains `failed` until the next daily cycle. No `jobs` or lock table is needed until more than one process is intentionally supported.

## Deferred deliberately

- Full-text or vector search: inject active global memory plus the active session memory initially; add retrieval only when memory volume makes that insufficient.
- A `memory_sources` join table: one strongest source message plus the review range is enough for v1.
- Guilds, projects, permissions, and configuration tables: V1 reads these boundaries from `.env`. A simple transport-scoped `users` allowlist is intentionally retained for future family access.
- PostgreSQL persistence for Tasks and Task Runs remains deferred; the accepted implementation uses the selected Agent Instance's SQLite database.
