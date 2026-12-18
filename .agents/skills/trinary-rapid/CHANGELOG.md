# Changelog

All notable changes to the `trinary-rapid` skill. Versions follow
[Semantic Versioning](https://semver.org/); each release's section is used as
its GitHub Release notes.

## 2.0.0

Breaking: the plan gains a fixed verify command and a review decision, and
the HTML report is removed. Rationale: `docs/revamp-plan-unhobbling.md` in
the repository.

### Changed

- The plan has a `## Verify` command fixed at the plan commit. It runs once
  after implementation, read from the plan commit rather than the working
  tree, and again on `HEAD` if review fixes changed code; changing it is a
  plan change. The plan commit's SHA is recorded in Decisions and committed
  with the implementation. With an ignored workspace, a SHA-256 of the
  approved `## Acceptance checks` and `## Verify` sections (with ticks
  ignored) is recorded instead and checked before verifying.
- The plan has a `## Review` decision. Every code change, refactors
  included, keeps one independent review; only docs, copy, or configuration
  with no behavior change may finish `self-verified`, with the reason given
  and the human able to override it at approval.
- The reviewer gets a brief (`references/review.md`): it reads checks from
  the plan commit, reads the verify output and reruns only what it doubts,
  and tags findings `Important`, `Nit`, or `Pre-existing`. A second review,
  on the new diff only, runs when a fix was large or the human asks.
- When the harness cannot start an independent reviewer, the agent asks the
  human whether to continue self-verified, as trinary-agents does.
- The report is Markdown only. Before presenting it, the agent checks that
  the `RESULT:` line agrees with the check results and that the review stamp
  matches what happened.
- The report's `status` stays `Awaiting Human Acceptance` after a change
  request until the report is rewritten.
- Implementation commits end with a `Verified:` trailer naming what ran, or
  `Verified: none`.
- `SKILL.md` is rewritten as goals, reasons, and hard limits (1,999 words,
  from 3,172). Templates are linked from `references/` instead of being
  repeated inline, and the backlog item template moves to
  `references/backlog-item-template.md`.

### Removed

- The HTML report: `scripts/render_report.py`, its tests,
  `references/report.md`, `assets/report/`, and `report.html`.

### Migration

- A rapid plan from 1.x has no `## Verify` section. 2.0.0 does not change it
  silently: the human finishes it on 1.1.0, or approves adding `## Verify`
  and `## Review` as a plan change.

## 1.1.0

### Changed

- The step 2 interview asks one question at a time instead of numbered
  rounds, matching trinary-agents 1.2.0. Each question takes the most
  consequential open decision, carries a recommendation with a short reason
  (alternatives listed with the recommended option first), and shows roughly
  how many material decisions remain. The human can still answer several at
  once or accept the remaining recommendations, which are recorded as
  decisions.
- The two-round interview cap is removed. The interview continues until the
  plan is decision-complete; once it needs more than about five questions,
  the agent pauses and recommends the full trinary-agents workflow, and the
  human decides. Choosing rapid anyway continues the interview.

## 1.0.0

### Added

- Initial release of `trinary-rapid`, a lightweight companion to
  `trinary-agents` for small features: branch, an interview capped at two
  rounds, one plan approval, implementation by the main agent with optional
  subagents, one independent review, a templated report, and a final human
  acceptance.
- Records live in `trinary-workspace/rapid/RF-XXXX--<slug>/` as `README.md`
  (the plan), `report.md`, and `report.html`, with the trinary-agents feature
  plan statuses `Draft`, `Approved`, `Implementing`,
  `Awaiting Human Acceptance`, and `Accepted`. The report's `status` mirrors
  the plan's.
- Fixed plan and report templates, also shipped as
  `references/plan-template.md` and `references/report-template.md`. The
  report opens with a `RESULT:` line and records acceptance check results,
  changes, findings, review, pending issues, and completed steps.
- An escalation rule that recommends a full trinary-agents feature plan for
  multi-module work, more than about five steps, or questions still open
  after the second interview round.
- After the report, the plan's passed acceptance checks are ticked and the
  plan, report, rendered report, new backlog items, and workspace README
  changes are committed with the implementation.
- A final human acceptance step: only explicit human acceptance sets
  `Accepted`, re-renders the report, and records an acceptance commit;
  requested changes return the plan to `Implementing`. When
  `trinary-workspace/` is ignored by Git, none of its files are committed
  unless the human asks for specific ones, such as backlog items.
- Resume rules for every plan status; `Implementing` rapid features resume
  from the step checklist and `git status`/`git diff`.
- Pending issues carry a Type `<bug|idea>:<low|medium|high>`, such as
  `bug:high`, shown as a badge coloured by severity.
- Shared backlog integration: out-of-scope pending issues become `BL-XXXX`
  items, and a rapid feature may start from a backlog item.
- Self-verified or skipped reviews are reported as "Not independently
  reviewed."
- `scripts/render_report.py` (Python 3 standard library only) validates
  `report.md` against the template and renders `report.html` with the
  `RESULT:` badge, every report section, and the plan's goal, scope, and
  decisions. It names every missing or invalid item and writes nothing when
  validation fails, and never overwrites a `report.html` it did not generate.
- The rendered page embeds the pinned DaisyUI 5.7.50 stylesheet and its MIT
  license notice from `assets/report/` and makes no network requests.
- The report uses the trinary-agents dashboard palette from
  `assets/report/report-theme.css`, with dark and light themes and a header
  toggle button that remembers the viewer's choice.
- `references/report.md` documents the renderer's checks, layout, and
  Markdown subset; `tests/test_render_report.py` covers it.
