---
name: trinary-tweak
description: Iterate on small, ad hoc changes — typically UI polish — in a fast human-in-the-loop session — the human asks, the agent changes, the human checks and gives feedback, repeat. No interview, plan, or per-change review; one session record and handoff in trinary-workspace/tweak/. Use when the human wants to tweak, polish, or iterate on something interactively, asks for a tweak session, or wants to resume or wrap up one. For changes that need upfront decisions or acceptance checks, use trinary-rapid; for multi-task features, use trinary-agents.
---

# Trinary Tweak

Run an interactive session of small changes where the human checks every
iteration, so the spec emerges from feedback and there is no interview, plan
approval, or reviewer gate. The skill adds a durable session record, a
checkpoint commit per kept change, a scope guard, and a handoff. Keep the
record in the target repository's root-level `trinary-workspace/tweak/`, not
under `docs/`, a home directory, or this skill's folder, using only Markdown
and the harness's own capabilities. The workflow gives
goals and reasons; plan your own work inside it.

## Hard limits

- **Keep the human's work safe.** Never revert, stash, or commit edits that
  do not belong to the session, never switch branches without asking, and
  never overwrite an existing tweak session or backlog item: the human may be
  mid-way through something you cannot see, and records are the history.
- **No commits on the default branch.** Checkpoints are meant to be cheap to
  keep or throw away, which they are not on the shared branch.
- **One `Active` session per branch.** Two open records for the same work
  split the history and make resuming ambiguous.
- **Never call a session independently reviewed** unless a reviewer that did
  not make the changes reviewed them at wrap-up. The human's checks and your
  own are not independent review; the stamp is how the human sizes theirs.
- **Never claim a check ran without evidence.** The record is only useful if
  it is true.
- **No push, merge, or pull request unless the human asks.** Those publish
  work the human owns.

## Records

```text
trinary-workspace/
├── README.md                     # what the folder holds; `Project name: <name>`
├── backlog/BL-XXXX--<slug>.md     # ideas and bugs for later
└── tweak/TW-XXXX--<slug>/
    └── README.md                 # focus, one entry per change, checks, handoff
```

Templates: [session](references/session-template.md),
[backlog item](references/backlog-item-template.md). Keep their frontmatter
keys and section names, and write `None` for sections that stay empty, so
any session can read a record written by another.

Statuses are `Active` (iterating) and `Closed` (handoff written). The human
approves each change as it happens, so there is no approval or acceptance
status, and `review: human-iterated` means checked by the human, not
independently reviewed. Both are tweak's own; do not align them with the
statuses and review values of trinary-agents and trinary-rapid.

Write to the record once per closed change and at wrap-up, not per
iteration, so the loop stays fast. When committing, stage only the
session's files and hunks, leave out OS metadata, and follow the repository's
commit convention (else a subject naming the session, such as
`TW-0001: tighten card spacing`). End commit messages with a `Verified:`
trailer naming what ran, for example `Verified: npm run lint (passed),
human-checked`, or `Verified: human-checked`. If `trinary-workspace/` is
ignored by Git, commit only implementation files unless the human asks for
specific workspace files.

## Scope guard

A tweak is a change the human can judge by looking at or trying it: layout,
styling, copy, component structure, small interaction behavior, and similar
local edits. Stop and recommend trinary-rapid or trinary-agents when a
request needs any of the following, because the human's eye cannot check it:

- a new or changed data model, API, persistence, migration, or backend logic;
- authentication, authorization, security, or payment behavior;
- coordinated changes across several modules, or decisions that should be
  settled before coding;
- acceptance that depends on designed tests rather than the human's judgment.

Say which applies; the human decides. If they continue here, record it in
Decisions. If they switch, first ask whether to keep, drop, or carry over the
change in progress (keep and drop as in step 3; a carried-over change stays
uncommitted, is logged as `— carried over` with its files, and is listed
under Open items with the workflow it moves to), then wrap up (step 4) and
start the other workflow.

## Workflow

### 1. Start or resume

Goal: never open a second session for work that already has one, and never
move the human's uncommitted work without asking.

Before creating anything, including a branch, look for `status: Active` in
`trinary-workspace/tweak/TW-*/README.md` and note each session's `branch`.
Only records in the working tree are found: in a project that commits
`trinary-workspace/`, a session that exists only on another branch is not
detected. Check these in order and act on the first that applies:

- **The human asks for a new session:** if none is `Active` on this branch,
  start one. Otherwise close the open one first: ask whether to keep its
  change in progress (closed as kept, with its checkpoint) or drop it (as in
  step 3); it is never carried into the new session. Take the next TW number,
  wrap up the open session (or each of them) naming the new ID in its
  Handoff, then create the new session and link the closed one in Focus.
- **One `Active` session on this branch:** resume it without asking (see
  [Resuming](#resuming)), opening the reply with
  `Continuing tweak session TW-XXXX (<title>)`, the last kept change, and any
  in-progress edits; then handle the request as its next change. The human
  can ask for a new session instead.
- **Several `Active` on this branch** (possible with sessions from 1.0.0):
  list each ID, title, and last change, and ask which to resume. Uncommitted
  session edits belong to the chosen one. Offer to wrap up the others with no
  change in progress, noting that in their Handoffs.
- **`Active` sessions only on other branches:** name each and its branch. With
  a clean worktree, ask whether to switch and resume or start a new session
  here. With uncommitted changes, do not offer the switch: say it would carry
  or block them, list them, leave moving them to the human, and offer a new
  session here.
- **None:** start a new session.

To start a new session:

1. If the current branch is the default branch or belongs to unrelated work,
   create a session branch (the repository's convention, else
   `tweak/<slug>`). If the worktree has uncommitted changes, list those files
   in Decisions as pre-existing: they stay out of Changes, checkpoints, and
   the handoff, and if a session edit must touch one, tell the human and
   stage only the session's hunks.
2. If the workspace `README.md` is absent, create it to say the folder holds
   this project's workflow records, with `Project name: <name>` (ask if
   unsure). If it does not mention `tweak/`, add that `tweak/` holds tweak
   sessions, one record and handoff per folder.
3. Take the next unused `TW-XXXX` number and write the session README from
   the [template](references/session-template.md), with the current `HEAD`
   as `base_commit`. Name it from the first request; retitle later if the
   focus shifts, but keep the folder name.
4. If the session starts from a backlog item, read it, set `origin`, mark the
   item `promoted` with `promoted_to: TW-XXXX`, and quote it in Focus; the
   session record is canonical from then on. For a promoted bug, confirm the
   reproduction no longer reproduces before the human checks the fix.
5. Checkpoints are on by default; turn them off only if the human asks, and
   record `checkpoints: off`.

Then start on the first request. There is no interview.

### 2. Iterate

For each request, read just enough to make the change, apply the scope guard,
and make the smallest edit that satisfies it, without fixing unrelated
things. Hand back briefly: what changed, which files, and where to look
(route, screen, component, or state).
If the harness can preview or screenshot, you may check first; that never
replaces the human's check. Then wait for feedback: feedback on the same
change is another iteration of it, with no record update.

Run checks that take seconds, such as a typecheck or lint on touched files;
leave full suites for wrap-up. Out-of-scope ideas and bugs go to the backlog;
mention them and keep going.

### 3. Close each change

A change is **kept** when the human approves it or moves on to an unrelated
request. If it is unclear whether they are moving on or still refining, ask
in one line. The entry records which (`kept (approved)` or
`kept (moved on)`).

A change is **dropped** when the human asks to discard it. Undo only this
change's edits:

- With checkpoints on, restore its hunks to the last checkpoint commit
  (`base_commit` if none yet).
- With checkpoints off, undo its edits from what you know you changed:
  earlier kept changes are also uncommitted and must stay.
- Never restore whole files that also hold pre-existing, human, or other
  changes' edits. If those overlap this change, show the overlap and ask.
  Afterwards, confirm with the human that it looks as it did before.

Append one entry under Changes:

```markdown
### C1: Tighten card spacing — kept (approved)

- Request: "the cards feel cramped, give them more room"
- Iterations: 3 — tried 24px gap (too loose), 12px (too tight); settled on 16px with 20px padding.
- Result: Card grid uses `gap-4` and `p-5`; hover shadow unchanged.
- Files: `src/components/CardGrid.tsx`, `src/components/Card.tsx`
- Commit: abc1234
```

The status after the title is `kept (approved)`, `kept (moved on)`,
`dropped`, or `carried over`. Record the final result, not every attempt; the
Iterations line keeps rejected alternatives in one sentence. For a dropped
change, say why under Result. `Commit:` is the checkpoint's short SHA, `none`
for dropped and carried-over changes, or `at wrap-up` for kept changes while
checkpoints are off.

With checkpoints on, commit each kept change's implementation hunks and record the
short SHA; the session README and backlog changes ride along with the next
checkpoint or wrap-up. Do not amend commits: checkpoints are restore points.

### 4. Wrap up

When the human says the session is done, asks for a handoff, or switches
workflow, settle any change in progress (step 3), then:

1. **Checks.** Run the relevant lint, typecheck, and tests for touched files,
   and record each command and result. For a failure, find out whether the
   session caused it, by reading the failure or by running the check against
   `base_commit` in a temporary worktree; a failure in a pre-existing
   uncommitted file is pre-existing. Fix session-caused failures and rerun
   (ask first if the fix would change something the human approved). Record
   pre-existing failures as such and do not fix them in this session, since
   that is unreviewed work outside its focus; offer to capture them in the
   backlog.
2. **Review**, only if the human asks: a reviewer subagent that did not make
   the changes gets the session README and the diff since `base_commit`,
   minus pre-existing changes, and checks correctness, regressions, and
   anything contradicting a kept change. Fix the findings the human agrees
   with, record them, and set `review: independent` and `reviewer`.
   Otherwise keep `review: human-iterated`.
3. **Handoff.** Two to four sentences of summary, the files the session
   changed since `base_commit` (one line each), open items, backlog items
   captured or promoted, and how to continue.
4. **Commit.** Commit remaining fixes, plus all kept changes if checkpoints
   were off, without pre-existing or carried-over hunks; replace each
   `Commit: at wrap-up` with the SHA. Set `status: Closed` and `closed_at`,
   then, unless the workspace is ignored, commit the session README and
   backlog changes. Give the human the summary, the record's path, and open
   items.

Later requests start a new session that links this one in Focus.

## Backlog

Sessions share `trinary-workspace/backlog/` with trinary-agents and
trinary-rapid: one `BL-XXXX--<slug>.md` per item, numbered with the next
unused four digits in `backlog/BL-*.md`, from the
[template](references/backlog-item-template.md). `type` is `idea` for new
behavior or `bug` for a defect in existing behavior; `status` is `open`
(captured), `discussing` (being shaped), `promoted` (became the feature or session in `promoted_to`), or
`dropped`. Mention `backlog/` in the workspace README when you create it.

- **Capture** when the human asks, or for an out-of-scope idea, bug, or
  pre-existing check failure. Check `open` and `discussing` items first and
  add to a match instead of duplicating. List captured IDs in the Handoff. A
  defect in the change being iterated on is part of that change.
- **Promote** when the human starts a session from an item (step 1).
- **Drop** when the human decides not to pursue it, with the dated reason.
  Never delete items; they are the history of what was decided.

## Resuming

Rebuild state from the session README and repository, not chat. Confirm the
current branch matches `branch`; a `Closed` session means new requests start a
new one.

For an `Active` session, compare the last logged change with `git log` since
`base_commit` and `git status`, setting aside the pre-existing files in
Decisions. With checkpoints on, uncommitted session edits after the last
checkpoint are the change in progress. With checkpoints off, uncommitted
edits also hold every kept change: match them against the files in Changes,
and treat the rest as the change in progress. A checkpoint commit with no
entry under Changes is a kept change whose record update was interrupted;
write its entry from the commit.

Report what you found, opening with
`Continuing tweak session TW-XXXX (<title>)`, then the last kept change and
any in-progress edits, and continue, or wrap up if asked.
