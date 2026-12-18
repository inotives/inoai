---
name: trinary-agents
description: Plan and deliver a multi-task feature with a human-approved plan, dependency-tracked tasks, checks fixed at the plan commit, one independent review of the finished feature (plus per-task review for risky tasks), and a single progress log in a project-root trinary-workspace/. Use when coordinating multi-task feature work, when asked to plan a feature and break it into tasks, capture or discuss backlog ideas and bugs for the next feature, or resume an existing trinary-workspace feature. For a small change of about five steps, use trinary-rapid instead.
---

# Trinary Agents

Deliver a feature the human can trust without reading every line: a plan they
approved, checks that were fixed before the work started, one fresh-context
review, and a short record that lets any session pick the work up again. Keep
that record in the target repository's root-level `trinary-workspace/`.

The workflow gives goals and reasons, not a state machine: plan your own work
inside it, within the hard limits below.

## Hard limits

- **No project changes before plan approval.** The human decides what gets
  built; approval is that decision.
- **No push, merge, pull request, or `Accepted` without the human asking.**
  Those actions publish or close work the human owns.
- **Checks are fixed at the plan commit.** Work that can edit its own checks
  can pass them without being right. Changing a check is a plan change and
  needs approval.
- **Never call work independently reviewed when the same agent built it.** The
  review stamp is how the human sizes their own review.
- **Never claim a check ran without evidence.** The record is only useful if
  it is true.
- **Preserve what you did not create.** Inspect before writing; never
  overwrite a feature, progress entry, or backlog item, and never stash, reset,
  or discard someone else's changes.

## Records

```text
trinary-workspace/
├── README.md                       # what the folder holds; `Project name: <name>`
├── backlog/BL-XXXX--<slug>.md       # ideas and bugs for later features
└── features/IP-XXXX--<slug>/
    ├── README.md                   # the plan: scope, decisions, checks, verify command
    ├── tasks.md                    # task list with status and depends_on
    └── progress.md                 # append-only log: tasks done, reviews, blockers, acceptance
```

Templates: [plan](references/plan-template.md),
[tasks](references/tasks-template.md),
[progress log](references/progress-template.md),
[backlog item](references/backlog-item-template.md). Keep their section names
and keys so another session, or the human, can find things.

Feature statuses (plan frontmatter), shared with trinary-rapid: `Draft` →
`Approved` → `Implementing` → `Awaiting Human Acceptance` → `Accepted`. A
change request during acceptance returns the plan to `Implementing`.

Task statuses (`tasks.md`): `todo`, `doing`, `done`, `blocked`. A task can
start when every task in its `depends_on` is `done`.

If `trinary-workspace/` is ignored by Git, commit none of its files unless the
human asks for specific ones; record that request in the plan's decisions.
Implementation files are committed as usual.

## Workflow

### 1. Branch

Work on a dedicated branch so the feature can be reviewed and dropped as one
unit. Follow the repository's naming convention, else `feat/<slug>` or
`fix/<slug>`. Continue on the current branch if it already is the feature's.
If existing changes make ownership unclear, ask the human.

### 2. Interview until the plan is decision-complete

Goal: no decision that could change the goal, scope, design, failure
behavior, or checks is left for the implementer to guess.

Find facts yourself: read `AGENTS.md` and project guidance, the code, callers,
tests, and configuration the feature touches. Ask the human only for choices
and context they own, and never re-ask what is settled. If the feature starts
from a backlog item, read it first and start from what it already says.

Ask one question at a time, because the human prefers to decide one thing at
a time and later questions often depend on earlier answers. Lead with the
open decision that shapes the most, recommend an answer with a short reason,
and word it so "yes" accepts. Use the harness's structured question tool when
there is one. Say roughly how many decisions remain; the human may answer
several at once or say "use your recommendations", and each accepted
recommendation is a recorded decision.

### 3. Write the plan and tasks, get one approval

Create the workspace `README.md` if absent, with `Project name: <name>` (ask
if unsure). Take the next unused `IP-XXXX` number and write `README.md` and
`tasks.md` from the templates.

What the plan must give the implementer and reviewer:

- **Acceptance checks** the human can recognize as "done".
- **A verify command** (or a short list) that proves them. Prefer commands
  that run the feature end to end over unit tests alone, because unit tests
  pass on code that is wired up wrong. Say which checks are manual.
- **Risk and review.** The whole feature always gets one review before
  acceptance. Name the tasks that also get their own review right after they
  finish: auth or permissions, CI workflows, migrations, release or install
  scripts, and the first task that sets a pattern later tasks copy. A mistake
  there spreads or ships before the feature review can catch it. Add others
  with a reason.

Tasks are small and verifiable, with `depends_on` (no cycles) and the files
each expects to touch, which shows what can run in parallel.

Present the plan and tasks together; there is no separate task approval. On
explicit approval, record it with its UTC time, set `status: Approved`, and
commit the plan, tasks, workspace README, and any promoted backlog item. This
is the **plan commit**. Then start `progress.md` with a `plan approved` entry
holding the plan commit's SHA; it goes into the first task's commit, because a
commit cannot record its own SHA.

With an ignored workspace there is no plan commit. Record instead, in that
entry, the SHA-256 of the plan's `## Acceptance checks` and
`## Verify` sections as approved, with every `[x]` read as `[ ]` so ticking a
check does not change it, and how you computed it, so the same computation
can detect drift later. It catches drift, not a deliberate edit to both.

If the plan must change materially later, stop, explain, and get approval
again; the new plan commit becomes the reference for checks.

### 4. Build

Set the plan to `Implementing`. You build the feature yourself by default:
you hold the plan and context, and handing each task to a fresh worker
mostly repeats that context.

Use subagents when it helps, and say why in the progress log:

- A task needs its own context window, for example heavy reading.
- Ready tasks touch different files and can run in parallel. Avoid parallel
  work on overlapping files; merge conflicts cost more than the time saved.
  Integrate parallel work onto the feature branch before dependents start.

For each task: set it `doing`, implement it in the project's real files, run
the checks that show it works, set it `done`, append a progress entry, and
commit the implementation with the task and progress updates. End the commit
message with a `Verified:` trailer naming what ran, for example
`Verified: pytest tests/test_config.py (passed)`, or `Verified: none`.

If the task is marked for per-task review, run that review (step 6) before
dependent tasks start, so they do not build on a flaw.

Out-of-scope ideas and bugs go to the backlog, not into the task.

### 5. Verify once

When every task is `done`, read the verify command from the plan commit
(`git show <plan-sha>:<plan-path>`), not from the working tree, and run it.
With an ignored workspace, first recompute the recorded hash; if it no longer
matches, stop and ask the human, because the checks changed without approval.
If it matches, read the verify command from the plan in the working tree.
Append the commit you verified, the commands, results, and evidence to the
progress log. A failure is work to fix, not a check to edit.

### 6. Review

Start a reviewer subagent with fresh context that did not build the work,
using the brief in [references/review.md](references/review.md). Give it the
plan commit SHA, the diff to review, and the verify output.

- **Feature review:** the diff from the plan commit (or branch point) to
  `HEAD`, including untracked files.
- **Per-task review:** that task's diff only.

Findings are tagged `Important` (blocks), `Nit` (fix if cheap, otherwise
list), or `Pre-existing` (to the backlog). Fix Important findings, rerun the
affected checks, and send the reviewer only the diff since its last review,
with its earlier findings so it does not repeat them. Stop at three rounds: if
Important findings remain, they are usually a sign the approach is wrong, so
ask the human whether to change the approach rather than patch again.

Record each round in the progress log with the stamp `review: independent`. If
the harness cannot start an independent reviewer, tell the human and ask
whether to continue with `review: self-verified` or run the review in another
session; do not decide this alone, because it lowers what the stamp
promises. If the human asks to skip review, stamp `review: skipped`.

### 7. Acceptance

If code changed after the last verify run, run the verify command again on
`HEAD`, so the evidence the human sees describes the commit they accept. Set
the plan to `Awaiting Human Acceptance`. Show the human the verify
result, the review stamp and findings, what changed, any limits, and the
backlog items you captured. Only the human's explicit acceptance sets
`Accepted`: record it with its UTC time, append an acceptance entry, and
commit. If they request changes, record them, return to `Implementing`, and
treat material changes as a plan change.

## Blockers

When a decision or action only the human can give stops a task, set it
`blocked`, append a blocker entry (what is needed, why, options), and ask.
Keep working only on tasks the answer cannot change. Record the human's reply,
quoted where practical, and what you verified yourself, then continue.

## Backlog

`trinary-workspace/backlog/BL-XXXX--<slug>.md`, one item per file, `type`
`idea` or `bug`, from the [template](references/backlog-item-template.md).
Mention `backlog/` in the workspace README when you create it.

- **Capture** when the human asks, when review finds a `Pre-existing` issue,
  or when work or acceptance turns up something out of scope. Check `open`
  and `discussing` items first and add to a match instead of duplicating. A
  bug in the current scope is a finding or a blocker, not a backlog item.
- **Discuss** when the human wants to: list `open` and `discussing` items,
  set the chosen one `discussing`, and append each round with a date and the
  human's words.
- **Promote** only when the human picks an item for the next feature: the
  new branch must contain the item, the plan's `origin` names it, and the
  item becomes `promoted` with `promoted_to`. A promoted bug needs a check that
  fails before the fix and passes after.
- **Drop** when the human decides not to pursue it, with the dated reason.
  Never delete items; they are the history of what was decided.

Commit backlog changes with the next checkpoint on the current branch.

## Resuming

Rebuild state from the records, not from chat. Check the plan's `status` and
that you are on its `branch`.

- `Draft`: resume the interview from the plan's open questions, or present
  the plan for approval.
- `Approved` or `Implementing`: read `tasks.md`, `progress.md`, and
  `git log` and `git status` since the plan commit. If the plan is approved
  but no `plan approved` progress entry exists, find the plan commit in
  `git log` and add it. Uncommitted changes may be an interrupted task; check
  them against the task before continuing. Continue with the next unfinished
  step: a task, the verify run, or a review round.
- `Awaiting Human Acceptance`: confirm the work and progress log are
  committed, then resume step 7.
- `Accepted`: finished; new requests are a new feature.

If records and repository disagree and the evidence does not settle it, ask
the human. Append a short progress entry saying what you found.

A feature folder with `tasks/*/handoffs/` was made by trinary-agents 1.x. Do
not convert or edit it: tell the human it needs 1.2.0 to finish, or can be
started again as a new feature.
