---
id: BL-0063
title: Local tools follow a swapped intermediate folder symlink
type: bug
status: open
created_at: 2026-12-01T12:27:13Z
source: IP-0010 T-0003 reviewer handoff
promoted_to: null
---

# BL-0063: Local tools follow a swapped intermediate folder symlink

## Description

The `openai-compatible` local tools (`src/inoai/connectors/agent-runtime/local-tools.ts`) check paths with realpath, then open them with `O_NOFOLLOW`. `O_NOFOLLOW` covers only the final path component. If a concurrent local process swaps an intermediate folder for a symlink between the check and the open, the read or the approved write follows it outside the project folder.

## Reproduction

- Steps to reproduce:
  1. Start a background process, for example one left by an approved `run_shell` command.
  2. Have it repeatedly swap `dir` between a real folder and a symlink to an outside folder.
  3. Call `read_file dir/x` in a loop.
- Expected: every open stays inside the project folder.
- Actual: in a narrow race window, the open can follow the swapped symlink.

## Context and evidence

- [IP-0010 T-0003 reviewer handoff](../features/IP-0010--openai-compatible-runtime/tasks/T-0003--local-tool-layer/handoffs/). The file is local and not committed.
- The plan wording ("after realpath checks") is met. The risk needs a concurrent local process.

## Discussion

- [2026-12-01] Captured by the project-manager from the T-0003 review follow-ups. The owner chose to defer it to the backlog when approving the T-0008 plan change.

## Open questions

- Should the fix compare the opened fd's device and inode against the checked path, or walk the path with an `openat`-style `O_NOFOLLOW` step at each level?
