# Linear Workspace Router

**Work in one Linear workspace. Each client sees their own work in their own workspace, kept up to date by itself.**

[![CI](https://github.com/niihhhall/linear-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niihhhall/linear-router/actions/workflows/ci.yml)
![Phase 1 done](https://img.shields.io/badge/phase%201-done-2ea44f)
![Tests 446 passing](https://img.shields.io/badge/tests-446%20passing-2ea44f)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node 22](https://img.shields.io/badge/Node-22-339933)
![Hosted on Render](https://img.shields.io/badge/hosted%20on-Render-46e3b7)
![Private](https://img.shields.io/badge/license-private-lightgrey)

## Table of contents
1. [About](#about)
2. [Features](#features)
3. [Status](#status)
4. [How it works](#how-it-works)
5. [Install and run](#install-and-run)
6. [How to use it](#how-to-use-it)
7. [Tests](#tests)
8. [Project layout](#project-layout)
9. [Contributing](#contributing)
10. [Credits](#credits)
11. [License](#license)

## About
**The problem.** Every Linear workspace is handled by hand. You switch workspaces and type the same updates twice. Client work and your own work sit together in the Markeye workspace, so you cannot show a client only their own work.

**What it does.** The router watches the hub workspace (Markeye). When you link a hub project to a client, it makes the same project in that client's own Linear workspace and copies every issue and comment change across within seconds. Anything marked `internal` never leaves Markeye. Later phases bring client changes back to Markeye and give Kiro one MCP tool that works in any workspace.

**Why we built it.** The official Linear MCP connects to one workspace at a time. No open-source Linear-to-Linear sync exists. Unito can do it but is a paid tool. So we built our own, hosted on Render.

**Challenges we solved.**
- **Echo loops:** a copy must never trigger a copy back. The router acts as its own Linear app (`Workspace Router`) in every workspace, so it can tell its own changes from yours.
- **Client privacy:** the `internal` check runs twice, once when a change arrives and again right before every write.
- **No data loss:** the router never deletes anything. A deleted or newly internal issue becomes Canceled plus a note on the other side.
- **Safe first links:** linking an existing client project shows a plan first. Nothing is written until you confirm that exact plan.

## Features
- One webhook route per workspace, with signature and 60 second replay checks.
- Link a project with a `client:<slug>` project label or the `router:link` command, always behind your confirmation.
- Issue copy: title, description, state, priority, estimate, due date, labels, parent, and assignee when that person is a client member. A write happens only when something changed.
- Comment copy with a `From <name>:` line. Comments starting with `[internal]` stay in Markeye.
- Project update copy (the posts on a project's Activity tab), Markeye to client only, with its health and a `Posted by <name>:` line. Updates starting with `[internal]` stay in Markeye.
- Issue links and issue ids in copied text point at the client's copies and show their titles, so `ESP-7` never opens the wrong issue.
- Client dashboard in Notion, kept up to date in real time from Markeye: a plain summary on top and a work board like Linear's, with nothing marked `internal`.
- Retries after 1, 5 and 15 minutes, with Linear rate limits respected.
- Write caps: 50 writes per job and 500 per hour per client workspace.
- Test mode: writes only to the test workspace, at most 5 issues per test run.
- One client per link: data from client A can never reach client B.
- JSON logs with ids only, never issue text, comment text or keys.

## Status
| Phase | What | State |
|---|---|---|
| 1 | One-way sync, Markeye to one test client, on Render | Done 2026-12-03 |
| 2 | Two-way sync, plus project details, milestones, documents and cycles | Code done 2026-12-03, real test next |
| 3 | MCP router for Kiro (any workspace, link and resync tools) | Done 2026-12-03 |
| 4 | Catch-up job, alerts, add-client command, client GitHub copy, first real client | Code done 2026-12-03; first real client next |

In the first real test (2026-12-03), issues and comments from Markeye showed up in the Especia workspace in about 2 seconds, and internal items stayed in Markeye. Since then the router runs for real on the Especia build (test mode off), and project updates copy across too (2026-12-06). Details: `build.md`.

## How it works
1. You change an issue or comment in Markeye.
2. Linear sends a webhook to `router-web` on Render.
3. `router-web` checks the signature, stores one job and answers at once.
4. `router-worker` picks up the job, checks the link, the privacy rules and the caps, then writes the change into the client workspace as the `Workspace Router` app.
5. Every write and every skip goes into the sync log in Postgres (`router-db`).

## Install and run
You need Node 22 or later, pnpm 10 (`corepack enable`), and a `.env` file. Copy the names from `.env.example`; values never go into git or chat.

```
pnpm install
pnpm check:env
pnpm test
pnpm dev:web
pnpm dev:worker
```

Hosting runs on Render: `router-web`, `router-worker` and `router-db`, described in `render.yaml`. The runbook with service ids, env names and webhooks is `docs/render.md`.

## How to use it
1. Pick a hub project and a client workspace that is in `config/workspaces.yaml`.
2. See the plan without writing anything:
   ```
   pnpm router:link preview --dry-run --hub "<Markeye project>" --client <slug> [--client-project "<client project>"] [--team <KEY>]
   ```
3. Save a proposal: `pnpm router:link propose --hub ... --client <slug>`. It prints a link id and a plan hash.
4. Run that exact plan: `pnpm router:link confirm <link id> --plan <hash>`.
5. From then on, changes copy by themselves.

The database takes no outside connections, so `propose` and `confirm` run as a Render one-off job on `router-worker` (see `docs/render.md`). Only `preview --dry-run` runs on your PC.

## Tests
- `pnpm test`: 446 unit tests, all offline.
- Postgres store contract (25 tests) runs on a throwaway Postgres 17 in CI on every push.
- `pnpm test:live`: read-only checks against real Linear (needs `.env`). Never runs in CI.
- Also: `pnpm lint`, `pnpm typecheck`, `pnpm check:dashes`, `pnpm codemap:check`.

## Project layout
- `src/domain/`: pure rules (mapping, privacy, signatures, link plans).
- `src/adapters/`, `src/services/`: Linear, Postgres and log connections.
- `src/actions/`: one module per sync step.
- `src/web/`, `src/workers/`: the webhook route and the job runner.
- `config/`: workspaces and guardrails.
- `db/migrations/`: SQL.
- `build.md`: what is built, what is next, test results.
- `.kiro/steering/`, `.kiro/specs/workspace-router/`: rules, requirements, design and tasks.
- `docs/`: Render runbook, troubleshooting, GitHub mirror plan.

## Contributing
This is a private build with one operator (Nihal). Work follows `.kiro/steering/`:
- Each task has a Linear issue in the `Workspace Router` project.
- Changes go straight to `main` after lint, types, tests, dash, code map and env checks pass. This repo uses no PRs.
- Never commit keys or client data. gitleaks runs in CI.
- No en or em dashes anywhere.

## Credits
- [SyncLinear](https://github.com/calcom/synclinear.com) by Cal.com (MIT, archived): reference design for the label trigger, webhook route, link table and echo guard. Ideas only, no code copied.
- [Linear](https://linear.app) API and SDK, [Render](https://render.com) hosting.
- README structure follows [How to Write a Good README File](https://www.freecodecamp.org/news/how-to-write-a-good-readme-file/) by Hillary Nyakundi on freeCodeCamp.

## License
Private. All rights reserved. No license file; do not copy or reuse without permission.
