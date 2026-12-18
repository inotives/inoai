---
name: trinary-rapid
description: Deliver a small, well-bounded feature or fix fast — a short interview asked one question at a time, one plan approval with a verify command fixed at the plan commit, implementation by the main agent, an independent review for code changes, a Markdown report, and a final human acceptance, kept in trinary-workspace/rapid/. Use when the human asks for a rapid or lightweight trinary feature, wants something done quickly without dependency-tracked tasks, or wants to resume a rapid feature. For multi-module work, more than about five steps, or dependency-tracked tasks, use the full trinary-agents workflow instead.
---

# Trinary Rapid

Deliver a small feature the human can accept quickly: one approved plan with
checks fixed up front, one implementation pass, one verify run, a review when
the change needs one, a short report, and the human's acceptance. Keep the
record in the target repository's root-level `trinary-workspace/rapid/`.

The workflow gives goals and reasons; plan your own work inside it.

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
- **Never claim a check ran without evidence.** The report is only useful if
  it is true.
- **Preserve what you did not create.** Inspect before writing; never
  overwrite a rapid feature or backlog item, and never stash, reset, or
  discard someone else's changes.

## Records

```text
trinary-workspace/
├── README.md                     # what the folder holds; `Project name: <name>`
├── backlog/BL-XXXX--<slug>.md     # ideas and bugs for later
└── rapid/RF-XXXX--<slug>/
    ├── README.md                 # the plan: scope, decisions, checks, verify, steps
    └── report.md                 # the report
```

Templates: [plan](references/plan-template.md),
[report](references/report-template.md),
[reviewer brief](references/review.md),
[backlog item](references/backlog-item-template.md).

Plan statuses, shared with trinary-agents: `Draft` → `Approved` →
`Implementing` → `Awaiting Human Acceptance` → `Accepted`. A change request
during acceptance returns the plan to `Implementing`. The report's `status` is
`Awaiting Human Acceptance` until the human accepts, then `Accepted`.

If `trinary-workspace/` is ignored by Git, commit none of its files unless the
human asks for specific ones; record that request in Decisions. Implementation
files are committed as usual.

## Workflow

### 1. Branch

Work on a dedicated branch so the change can be reviewed and dropped as one
unit. Follow the repository's naming convention, else `feat/<slug>` or
`fix/<slug>`. Continue on the current branch if it already is the feature's.
If existing changes make ownership unclear, ask the human.

### 2. Interview until the plan is decision-complete

Goal: no decision that could change the goal, scope, behavior, failure cases,
or checks is left for you to guess while building.

Find facts yourself: read `AGENTS.md` and project guidance, the code,
callers, tests, and configuration the change touches. Ask the human only for
choices and context they own, and never re-ask what is settled. If the
feature starts from a backlog item, read it first.

Ask one question at a time, because the human prefers to decide one thing at
a time and later questions often depend on earlier answers. Lead with the
open decision that shapes the most, recommend an answer with a short reason,
and word it so "yes" accepts. Use the harness's structured question tool when
there is one. Say roughly how many decisions remain; the human may answer
several at once or say "use your recommendations", and each accepted
recommendation is a recorded decision.

### 3. Check that rapid fits

Rapid is built for changes that fit in about five steps and a few modules,
because one review of one diff stops being enough beyond that. If the change
is bigger, or the interview passes about five questions, say which and
recommend trinary-agents; the human decides. If they choose trinary-agents,
stop and hand over the interview findings. If they choose rapid anyway,
record it in Decisions and finish the interview.

### 4. Write the plan and get approval

Create the workspace `README.md` if absent, with `Project name: <name>` (ask
if unsure), and mention `rapid/` in it. Take the next unused `RF-XXXX` number
and write `README.md` from the [plan template](references/plan-template.md).

What the plan must give you and the reviewer:

- **Acceptance checks** the human can recognize as "done".
- **A verify command** (or a short list) that proves them. Prefer commands
  that run the feature end to end, because unit tests pass on code that is
  wired up wrong. Say which checks are manual.
- **Review.** `independent` for any code change, including refactors
  described as having no behavior change: that claim is exactly what an
  unreviewed change gets wrong. `self-verified` is enough only for docs, copy,
  or configuration with no behavior change, where a reviewer would mostly
  re-read what the verify command already proved. Give the reason; the human
  can override it at approval.
- **Steps**, small and ordered.

On explicit approval, record it with its UTC time, set `status: Approved`,
and commit the plan, workspace README, and any promoted backlog item. This is
the **plan commit**. Then record its SHA in Decisions; that line goes into the
implementation commit, because a commit cannot record its own SHA.

With an ignored workspace there is no plan commit. Record instead, in
Decisions, the SHA-256 of the plan's `## Acceptance checks` and `## Verify`
sections as approved, with every `[x]` read as `[ ]` so ticking a check does
not change it, and how you computed it, so the same computation can detect
drift later. This catches drift, not a deliberate edit to both.

If the plan must change materially later, stop, explain, and get approval
again.

### 5. Implement

Set `status: Implementing`. Build it yourself; use a subagent only when a
step needs its own context or independent steps can run in parallel, and note
who did what in Decisions. After each step, tick it with a one-line note:
what changed and which checks ran, for example
`- [x] 2. Add config parser — added src/config.py; ran pytest tests/test_config.py (passed)`.

Out-of-scope ideas and bugs go to Pending issues, not into the scope.

### 6. Verify once

Read the verify command from the plan commit (`git show <plan-sha>:<plan-path>`),
not from the working tree, and run it. With an ignored workspace, first
recompute the recorded hash; if it no longer matches, stop and ask the human,
because the checks changed without approval. If it matches, read the verify
command from the plan in the working tree.
Record in Decisions the commit you verified and the result, and keep the
output for the report. A failure is work to fix, not a check to edit.

### 7. Review, if the plan calls for it

For `review: independent`, start a reviewer subagent with fresh context that
did not build any part of the work, using the
[reviewer brief](references/review.md). Give it the plan commit SHA, the diff
since the plan commit (or the branch point) including untracked files, and
the verify output.

Fix `Important` findings and rerun the affected checks. Fix `Nit` findings if
cheap, otherwise list them. `Pre-existing` findings go to Pending issues and
the backlog. One review is the default; run a second, on the new diff only,
when a fix was large enough that you would not trust it unreviewed, or when
the human asks.

If the harness cannot start an independent reviewer, tell the human and ask
whether to continue with `review: self-verified` or run the review in another
session; do not decide this alone, because it lowers what the stamp promises.
If the plan said `self-verified`, or the human asks to skip review, stamp the
report accordingly. In every case other than `independent`,
the report says `Not independently reviewed.` Record who reviewed, or why
not, in Decisions.

### 8. Write the report

If code changed after the verify run, run the verify command again on
`HEAD`, so the report describes the commit the human accepts. Set the plan to
`Awaiting Human Acceptance` and tick the acceptance checks that passed.
Write `report.md` from the [report template](references/report-template.md).
What the reader needs:

- `RESULT: DELIVERED` (every check passed), `RESULT: NOT_DELIVERED` (the
  goal is not met or no check passed), or `RESULT: PARTIAL`, with why.
- Each acceptance check with its command and result (`passed`, `failed`,
  `not run`) and evidence.
- The review stamp (`independent`, `self-verified`, or `skipped`) and the
  findings with their tags.
- Pending issues, each with a type such as `bug:high` and its backlog ID.

Before presenting it, check these, because the human reads the report
instead of the diff:

- The `RESULT:` line agrees with the check results.
- Every plan acceptance check has a row, and no result is claimed without
  evidence.
- `review` and `reviewer` match what happened: `reviewer` names the reviewer
  for `independent` and is `null` otherwise, and any review other than
  `independent` says `Not independently reviewed.`
- Each pending issue is either captured in the backlog or marked `-`.

A section that does not apply says `None`.

### 9. Commit and present

Commit the implementation, plan, report, new backlog items,
and any workspace README change together. End the commit message with a
`Verified:` trailer naming what ran, for example
`Verified: make e2e (passed)`, or `Verified: none`. With an ignored workspace,
commit the implementation files only and tell the human where the plan and
report are. Give the human the outcome line, the report paths, and the
pending issues, and ask them to accept or request changes.

### 10. Get human acceptance

Only the human's explicit acceptance sets `Accepted`: record it with its UTC
time, set `status: Accepted` in the plan and report, capture any
limitations they want kept as backlog items, and commit. If they request
changes, record the request, return the plan to `Implementing`, treat material
changes as a plan change, and go through steps 5 to 9 again for the change.
The report keeps `Awaiting Human Acceptance` until step 8 rewrites it. Changes
after acceptance are a new rapid feature.

## Backlog

`trinary-workspace/backlog/BL-XXXX--<slug>.md`, shared with trinary-agents,
one item per file, `type` `idea` or `bug`, from the
[template](references/backlog-item-template.md). Mention `backlog/` in the
workspace README when you create it.

- **Capture** when the human asks, or for an out-of-scope pending issue.
  Check `open` and `discussing` items first and add to a match instead of
  duplicating. A bug in the current scope is fixed or reported, not captured.
- **Promote** when the human picks an item: the plan's `origin` names it, and
  the item becomes `promoted` with `promoted_to: RF-XXXX`. A promoted bug needs
  a check that fails before the fix and passes after.
- **Drop** when the human decides not to pursue it, with the dated reason.
  Never delete items; they are the history of what was decided.

## Resuming

Rebuild state from the plan and repository, not from chat. Check the plan's
`status` and that you are on its `branch`.

- `Draft`: resume the interview or approval.
- `Approved`: start step 5.
- `Implementing`: compare ticked steps with `git status`, `git diff`, and
  `git log` since the plan commit. Verify partial work from the diff, tell
  the human what you found, and continue from the first unticked step. With
  every step ticked, continue at step 6, or at step 7 or 8 if Decisions
  already records a verify run or review made after the latest change
  request. If Human acceptance records a
  change request, follow step 10.
- `Awaiting Human Acceptance`: confirm the report and implementation are
  committed, then step 10.
- `Accepted`: finished; new requests are a new rapid feature.

A plan with no `## Verify` section was written by trinary-rapid 1.x. Do not
change it silently: ask the human to finish it on 1.1.0, or to approve adding
`## Verify` and `## Review` as a plan change.
