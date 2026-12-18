# Changelog

All notable changes to the `trinary-tweak` skill. Versions follow
[Semantic Versioning](https://semver.org/); each release's section is used as
its GitHub Release notes.

## 1.1.0

A light pass to match the conventions of trinary-agents 2.0.0 and
trinary-rapid 2.0.0. The workflow and the session record format are
unchanged; sessions from 1.0.x resume as before.

### Changed

- `SKILL.md` is rewritten as goals, reasons, and hard limits: 2,253 words,
  from 2,953, and 27 uses of "never / do not / only", from 36. Each hard
  limit (the human's work and records, the default branch, one open session
  per branch, the review stamp, evidence for checks, push and merge) now says
  why it holds, and session start-up states its goal before its cases.
- The session template and the backlog item template move to
  `references/session-template.md` and
  `references/backlog-item-template.md`. The change-entry format stays in
  `SKILL.md` step 3.

### Added

- Commits end with a `Verified:` trailer naming what ran, for example
  `Verified: npm run lint (passed), human-checked`, or
  `Verified: human-checked`, matching the other trinary skills.

## 1.0.1

### Fixed

- Starting a tweak no longer opens a second session while one is still
  `Active` on the branch. The start step first looks for `Active` sessions:
  it resumes the branch's single open session automatically and says so
  (`Continuing tweak session TW-XXXX (<title>)`), asks before switching to a
  session on another branch (and does not offer the switch when there are
  uncommitted changes), and asks which to resume when a branch has several.
- A branch now has at most one `Active` session. Asking for a new session
  first keeps or drops the open session's change in progress, wraps that
  session up with a Handoff naming the new session, then starts the new one.
- Documented that only session records in the working tree are detected, so
  in projects that commit `trinary-workspace/`, sessions that exist only on
  another branch are not found.

## 1.0.0

### Added

- Initial release of `trinary-tweak`, a companion to `trinary-agents` and
  `trinary-rapid` for interactive sessions of small changes, such as UI
  polish: the human asks, the agent changes, the human checks and gives
  feedback, repeat. No interview, plan approval, or per-change review.
- One record per session in `trinary-workspace/tweak/TW-XXXX--<slug>/README.md`,
  written once per kept, dropped, or carried-over change rather than per
  iteration, with the request, iterations tried, result, files, and checkpoint
  commit.
- Checkpoint commits per kept change by default, never on the default branch,
  so any approved state can be restored; the human can turn them off.
- Safe handling of the human's work: uncommitted files present at session
  start are recorded and excluded from checkpoints and the handoff, and a
  dropped change is undone hunk by hunk, with or without checkpoints.
- A scope guard that recommends trinary-rapid or trinary-agents for data
  model, API, backend, security, or multi-module work, or acceptance that
  needs designed tests, and settles the change in progress before switching.
- A wrap-up that runs the project's checks, separates session-caused failures
  from pre-existing ones, writes a handoff, optionally runs one independent
  review on request, and moves the session from `Active` to `Closed`. Sessions
  are recorded as `review: human-iterated` unless an independent reviewer ran.
  With checkpoints off, kept changes are committed together at wrap-up.
- Shares the trinary-workspace backlog, with its own copy of the item
  template; a session can start from a backlog item and promote it
  (`promoted_to: TW-XXXX`). Active sessions can be resumed from their record
  and the repository.
