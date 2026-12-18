---
id: BL-0080
title: Heartbeat LaunchAgent default home is a test home
type: bug
status: open
created_at: 2026-12-18T14:34:29Z
source: RF-0003 independent review
promoted_to: null
---

# BL-0080: Heartbeat LaunchAgent default home is a test home

## Description

With no `--connect-dir`, `inoai heartbeat launchagent` targets `.robin-xai-test` (`renderLaunchAgent` in `src/inoai/heartbeat/launchagent.ts`). Every other command uses the default home: `.inoai-connect` when it exists, else `inoai-connect` (RF-0003). The LaunchAgent default should match, or the command should require `--connect-dir`.

## Context and evidence

- Found as a `Pre-existing` finding by the RF-0003 independent reviewer on 2026-12-18. RF-0003 did not change this default.
- `renderLaunchAgent` calls `resolveRuntimeHome(checkout, command.connectDirectory ?? ".robin-xai-test")`.

## Discussion

None yet.

## Open questions

- Use the shared default (`implicitHomeName`), or make `--connect-dir` required for `heartbeat launchagent`?
