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
- Branches: not used for this repo since 2026-12-03 (see above). If the operator asks for a PR again, the branch is `<team>-<n>-<task-slug>`, copied from the issue.
- Linear link: the commit message starts with the issue id, and the Linear issue gets a comment with the commit sha and the test command.
- Operator rule for this repo (2026-12-03): no PRs. Code and docs are committed and pushed straight to `main`, in small commits named `<TEAM>-<n> T07: <what>`. Before every code push: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm check:dashes`, `pnpm codemap:check`, `pnpm check:env` all pass, plus `pnpm test:live` when Linear calls changed. After the push: wait for CI on `main`; a red CI is fixed at once with a failing test first.
- PRs 1 to 5 (T01 to T04 and MARKEYE-197) went through PRs before this rule.

## Review
- No bot review while there are no PRs. CodeRabbit never answered on PRs 1 to 5.
- The agent reviews its own diff before each push (tests first, no secrets, no dashes, layer rules).
