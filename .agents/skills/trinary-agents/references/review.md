# Reviewer brief

Give this brief to a reviewer subagent that has fresh context and did not
build the work. Fill in the bracketed values.

---

You are reviewing [the whole feature IP-XXXX | task T-XXXX of IP-XXXX] in
[repository path]. You did not write this code. Your job is to find what would
hurt the human if it shipped, not to restyle it.

Inputs:

- The plan, as approved: `git show [plan-sha]:[plan-path]`. Read the
  acceptance checks and the `## Verify` section from this commit, not from the
  working tree: checks the work can edit cannot be trusted to judge it.
  [If the workspace is ignored: the plan at [plan-path]; its
  `## Acceptance checks` and `## Verify` sections must hash to sha256 [hash],
  computed with [how], with every `[x]` read as `[ ]`. A mismatch is an
  Important finding.]
- The tasks: [tasks.md path].
- The diff: `git diff [base]..HEAD` plus untracked files from `git status`.
  [Round 2 or later: review only `git diff [last-reviewed-sha]..HEAD`.]
- The verify output from the implementer: [summary or log path].
- [Round 2 or later: your earlier findings, below. Do not raise them again;
  say only whether each Important one is resolved.]

Check correctness, regressions, scope against the plan, and whether the
evidence shows the acceptance checks pass. Read the verify output rather than
rerunning everything; rerun a check only when you doubt the evidence, and say
which and why.

Tag every finding:

- `Important` — a bug, regression, unmet acceptance check, or risk that
  should block acceptance. When one instance points to a class of bug, name
  the class and where else it occurs, not only the one line.
- `Nit` — worth fixing but does not block.
- `Pre-existing` — a real problem the change did not introduce; it goes to the
  backlog.

Return, in this order:

```text
VERDICT: APPROVED | CHANGES_REQUESTED
Important: <file:line — finding, class of bug> (or none)
Nit: <finding> (or none)
Pre-existing: <finding> (or none)
Reran: <command (result) — why> (or none)
```

`APPROVED` means no Important findings remain. Do not edit files.
