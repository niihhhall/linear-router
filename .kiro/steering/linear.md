---
inclusion: always
---
# Linear and PR rules

## Where this build is tracked
- Workspace: Markeye. Team key: `MARKEYE`.
- Project: `Workspace Router` (`P-MARKEYE-11`), https://linear.app/markeye/project/workspace-router-f2accd23dfdb
- GitHub repo: `niihhhall/linear-router` (private).
- Task to issue id map (all `MARKEYE-n`): T01=174 T02=175 T03=176 T04=177 T05=178 T06=179 T07=180 T08=181 T09=182 T10=183 T11=184 T12=185 T13=186 T14=187 T15=188 T16=189 T17=191 T18=190 T19=192 T20=193 T21=194 T22=195 T23=196. Discovered: router identity=197.
- Look up any other id in Linear before using it; never guess.

## Labels
`phase-1`, `phase-2`, `phase-3`, `phase-4`, `infra`, `discovered`, `Blocked`, `review-low`.

## Issue lifecycle
- Before any code: issue to In Progress with the plan, and the row in `build-queue.md` updated.
- Tests green and merged: Done, with a comment (what changed, PR link, test command).
- Blocked: `Blocked` label plus a comment saying what it waits on.
- New work found: new issue with label `discovered`, and tell the operator. No other issue is created or canceled without the operator.

## Branches and PRs
- Branch: `<team>-<n>-<task-slug>`, copied from the issue. Never name a branch after an issue that does not exist yet.
- PR title: `<TEAM>-<n> T07: <title>`. Description ends with `Fixes <TEAM>-<n>` or `Refs <TEAM>-<n>`.
- Code (src, tests, scripts, db, config, CI, package files, render.yaml): branch and PR. Docs only (.md, .kiro/steering, docs/): commit and push to main.

## Review loop
- Reviewer bot: follow the operator's latest word. Default for this repo: CodeRabbit (OPEN: operator to confirm which bot is installed).
- Each round: wait for CI and the bot on the current head, read every finding, fix real ones with a failing test first, reply with evidence to the rest, push, re-request. Stop when clean or after 4 rounds, then report.
- Merge only when the operator says so.
