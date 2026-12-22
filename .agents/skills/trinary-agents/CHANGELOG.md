# Changelog

All notable changes to the `trinary-agents` skill. Versions follow
[Semantic Versioning](https://semver.org/); each release's section is used as
its GitHub Release notes.

## 2.0.0

Breaking: a new workspace format and workflow, trimmed to what current models
need. Rationale and evidence: `docs/revamp-plan-unhobbling.md` in the
repository.

### Changed

- One fresh-context review of the whole feature before acceptance replaces a
  reviewer for every task. Tasks the plan marks as risky (auth or
  permissions, CI workflows, migrations, release or install scripts, and the
  first task that sets a pattern) still get their own review before
  dependent tasks start.
- Review findings are tagged `Important`, `Nit`, or `Pre-existing`; only
  `Important` blocks, and `Pre-existing` goes to the backlog. After the first
  round the reviewer sees only the new diff and does not repeat earlier
  findings. Three rounds remain the cap, after which the human is asked
  whether to change the approach.
- The plan has a `## Verify` command fixed at the plan commit. It runs once
  when every task is done, read from the plan commit rather than the working
  tree, and again on `HEAD` before acceptance if review fixes changed code;
  the reviewer reads its output and reruns only what it doubts. The plan
  commit's SHA is recorded in the first progress entry, committed with the
  first task. With an ignored workspace, a SHA-256 of the approved
  `## Acceptance checks` and `## Verify` sections (with ticks ignored) is
  recorded instead and checked before verifying.
- The main agent builds the feature. Subagents are used when a task needs its
  own context, or to run ready tasks in parallel when their files do not
  overlap. The project-manager, worker, and reviewer roles are gone.
- Records are the plan `README.md`, one `tasks.md`, and one append-only
  `progress.md` per feature, replacing task folders and per-role handoff
  files. Task statuses are `todo`, `doing`, `done`, and `blocked`.
- The plan and task list are approved together, once.
- Implementation commits end with a `Verified:` trailer naming what ran, or
  `Verified: none`.
- A blocked task no longer pauses tasks the human's answer cannot change.
- When the harness cannot start an independent reviewer, the agent asks the
  human whether to continue self-verified or review in another session.
- Resuming covers each plan status, from `Draft` to `Accepted`.
- `SKILL.md` is rewritten as goals, reasons, and hard limits (1,999
  words, from 5,293). Templates and the reviewer brief move to
  `references/`.
- With an ignored `trinary-workspace/`, no workspace file is committed unless
  the human asks, as in trinary-rapid.

### Removed

- The feature dashboard: `scripts/generate_dashboard.py`, its tests,
  `references/dashboard.md`, and `assets/dashboard/`.

### Migration

- Features started on 1.x (folders with `tasks/*/handoffs/`) are not
  converted. 2.0.0 leaves them untouched and asks the human to finish them
  on 1.2.0 or start them again.

## 1.2.0

### Changed

- The step 2 plan interview asks one question at a time instead of a numbered
  round. Each question takes the most consequential open decision on the
  frontier, carries a recommendation with a short reason (alternatives listed
  with the recommended option first), and shows roughly how many material
  decisions remain. The human can still answer several at once or accept the
  remaining recommendations, which are recorded as decisions.

## 1.1.1

### Added

- Backlog items have a `type` of `idea` or `bug`. Bug items record
  reproduction steps and expected versus actual behavior, and backlog reviews
  show each item's type.
- Promoted bugs use a narrower plan interview, may be a single-task IP, and
  must include an acceptance check that fails before the fix and passes after
  it. Bug-fix branches default to `fix/<slug>`.
- Guidance on when a bug is a backlog item versus a reviewer finding or a
  blocker.
- The dashboard generator warns when a task's `feature` does not match its
  feature README `id`.

### Changed

- The backlog item template's `Idea` section is now `Description`.
- Creating `backlog/` adds a mention of it to an existing workspace README
  that does not describe the backlog.

### Fixed

- `partial` worker outcomes are limited to two redispatches per task before
  the blocker process, so the loop cannot repeat indefinitely.

## 1.1.0

### Added

- **Backlog.** `trinary-workspace/backlog/BL-XXXX--<slug>.md` items capture
  ideas, worker and reviewer follow-ups, and acceptance limitations. Items are
  discussed with the human and promoted into a new feature plan (recorded as
  the plan's `origin`) or dropped; they are never deleted.
- `Follow-ups` section in worker and reviewer handoffs for out-of-scope ideas;
  required changes stay in reviewer findings.
- Feature README template with fixed sections, including `origin`, plan
  approval, and human acceptance.
- "Resuming a feature" procedure that rebuilds state from task records,
  handoffs, and git history, including plans still in `Draft` or awaiting
  acceptance.
- Handling for `partial` and `blocked` worker outcomes.
- Reviewers rerun the checks that prove acceptance criteria and record which
  checks they ran versus relied on from the worker.
- Default commit message convention when the repository has none.
- `references/dashboard.md` with the full dashboard description.
- Dashboard generator rejects task statuses not in the status table.

### Changed

- A failed third rework round and a task that needs a plan change now go
  through the `blocked` process, pausing the whole feature until the human
  decides.
- Feature plan returns to `Implementing` when the human requests changes at
  acceptance; step 4 sets `Implementing` on the first dispatch.
- Promoting a backlog item starts at step 1, on a branch that contains the item.
- Checkpoint commits include backlog items captured at that point.
- `queued` now means "dependencies not yet done"; the project-manager's
  status-only rule applies once a task is dispatched.
- SKILL.md dashboard section reduced to when and how to generate it; layout
  details moved to the reference file.

### Fixed

- `blocked` tasks appear in the dashboard's Project manager lane, as
  documented, instead of the Reviewer lane.
- The dashboard embeds the same DaisyUI stylesheet it validates.
- Stale dashboard test that had silently stopped checking for `innerHTML`.

### Removed

- Unused bundled Tailwind Browser and D3 files, their license notices, and a
  duplicate DaisyUI copy (about 1.7 MB).
- Undocumented `needs_human` and `waiting_human` dashboard statuses.
