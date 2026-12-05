---
id: BL-0072
title: Run the repo-pinned skills CLI on the dev path
type: bug
status: open
created_at: 2026-12-05T01:10:26Z
source: IP-0011 T-0001 worker and reviewer handoffs
promoted_to: null
---

# BL-0072: Run the repo-pinned skills CLI on the dev path

## Description

On non-standalone runs, skill installs spawn `npx --yes skills add` with `cwd` set to a temp staging folder outside the repo (`src/inoai/skills/skill-acquisition.ts:91-95`, `:130`). `npx` therefore fetches the latest registry `skills`, currently 1.10.1 with `tar@7.5.24`, and ignores the repo lockfile and the IP-0011 `tar` 8 override. Dev installs still run `tar` versions with known advisories. Only the standalone executable gets the audited `skills@1.7.4` + `tar` 8.

## Reproduction

- Steps to reproduce: run `node dist/index.js skills add <archive url> --skill <id> --dir <temp agent>`, then inspect the npx cache.
- Expected: the repo's pinned `skills@1.7.4` with `tar` 8 runs.
- Actual: registry `skills@1.10.1` with `tar@7.5.24` runs.

## Context and evidence

- IP-0011 T-0001 worker handoff 2 and reviewer handoff 1 (local workflow records).

## Discussion

- [2026-12-05] Captured by the project-manager from the T-0001 follow-ups.

## Open questions

- Resolve `node_modules/skills/bin/cli.mjs` from the install, or keep `npx` with a pinned version and `--prefix`?
