---
inclusion: always
---
# Linear and PR rules

## Where this build is tracked
- Workspace: Markeye. Team key: OPEN (operator to confirm, likely `MARKEYE`).
- Project: `Workspace Router` (OPEN: not created yet, waits on operator yes).
- Task to issue id map: OPEN (fill in after the issues are created, for example `T01=MARKEYE-120`).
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
