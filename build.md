# Build status: Linear Workspace Router

Last updated: 2026-12-03.

## What we build now
T01 repo scaffold (PR 1), T02 registry (PR 2) and T03 Linear service (PR 3) are done. The router reads the workspace list and safety limits, fails closed on a missing workspace or key, and talks to Linear per workspace with rate limit back off. The router now acts as the Linear OAuth app `Workspace Router` in each workspace (MARKEYE-197, PR 4), so its writes never look like the operator. T04 database (PR 5) is done: tables for workspaces, links, matching ids, jobs and the sync log, with database rules for R4 and R7. T05 webhook intake (commit `a74054b`) is done: `POST /webhooks/linear/:workspace` checks the Linear signature and the 60 second window, stores one job per delivery and answers at once; `GET /healthz`; at start the router records each workspace and its app user. T06 link is done: `pnpm router:link` shows a plan (`preview --dry-run` needs no database), proposes a link, and confirms only the exact plan shown; test mode and write caps are checked before any write. T07 issue sync out is done: the worker (`pnpm start:worker`) copies hub issues into the linked client project, updates them only when something changed, and closes the mirror (Canceled plus one note) when an issue is deleted, archived, moved out or marked internal. T08 comment sync is done: comments on shared issues are copied with a `From <name>:` line; a comment that starts with `[internal]` never leaves Markeye, and a deleted or newly internal comment has its copy replaced by a short note. All Phase 1 code is built. Next: T09 Render deploy (needs your yes before anything is created), then T10 the first real test in Especia. Code goes straight to `main` (operator rule 2026-12-03), with all checks run first.

## What it does (plain words)
1. You work in Markeye as usual.
2. You add the project label `client:acme` to a project.
3. The router asks you to confirm, then makes the same project in the Acme workspace.
4. From then on, changes to issues and comments copy across by themselves.
5. Anything marked `internal` stays in Markeye only.
6. From Phase 2, changes the client makes come back to Markeye.
7. From Phase 3, Kiro can work in any workspace through one MCP tool.

## What is left
- Phase 1 (T01 to T10): scaffold, registry, Linear service, database, webhook intake, linking, issue and comment sync out, Render deploy, sandbox test.
- Phase 2 (T11 to T12, T22, T23): two-way sync, project details and milestones, project documents, cycles.
- Phase 3 (T13 to T15): MCP router for Kiro, local and hosted.
- Phase 4 (T16 to T19): catch-up job, alerts, add-client command, first real client.
- Phase 4b (T20 to T21): your repo copies itself to the client's GitHub repo on each push to main, and commit links show on the client's Linear issues. Runbook: `docs/github-mirror.md`.

## Future build
- Each new client: run one add-client command, add one line to `config/workspaces.yaml`, set two env vars on Render.
- Possible later: a small web page that shows link health; other hubs besides Markeye.

## Tests
- Done: T01 unit tests (31): dash cleaning, error classes and fix lines (kept equal to `docs/troubleshooting.md`), code map, dash check, env check. CI green on main at `d3cbbc3`.
- Done: T02 unit tests (45 more, 76 total): registry rules (one hub, unique slugs, no shared env names), fail closed on unknown workspace or empty key or secret, no key value in errors, test mode values and write block, guardrail limits (tighten only), config loader. CI green on main at `d029931`. Real `.env` check passed (presence only).
- Done: T03 unit tests (28 more, 104 total): wait times from Linear headers, retries, error mapping, per workspace key and rate limit state. `pnpm test:live` (read-only, dev PC only) passed for markeye and especia. CI green on main at `6b864ff`.
- Done: OAuth app check (2026-12-03): both apps give a 30 day token, viewer is `Workspace Router`.
- Done: MARKEYE-197 unit tests (14 more, 118 total): app token request, reuse, renew before expiry and after a 401, shared request for parallel calls, token errors with fix hints, no secret or token in errors. `pnpm test:live` passed (both workspaces act as the app). CI green on main at `9aa2118`.
- Done: T04 tests: store contract (workspaces, job queue with dedupe, claim, retry, lease, links with R7, entity map, sync log) on memory locally and on Postgres 17 in CI; migration rules. 150 tests locally, plus 25 Postgres tests in CI. CI green on main at `b0c6d94`.
- Done: T05 tests (36 more, 187 total locally): webhook signature and replay window, intake answers for every case, logs without content, HTTP route over raw bytes, health check, workspace bootstrap. CI green on main at `a74054b`.
- Left for T05: a real Linear webhook end to end, after T09 gives a public URL.
- Done: T06 tests (41 more, 243 total locally): match plan, Linear project reads and createProject (never repeated after a network error), link propose, preview and confirm, label trigger, command. Live read-only dry run of the Especia pair. CI green on main at `bb43e26`.
- Left for T06: a real confirm against the Render database (T09), first write test in T10 (max 5 issues, operator yes).
- Done: T07 tests (58 more, 301 total locally): field mapping, issue reads and writes, copy step, caps and test mode before writes, closing and reopening mirrors, worker with echo guard and retries. Live read-only team context. CI green on main at `26a4c66`.
- Left for T07: first real write in T10.
- Done: T08 tests (23 more, 324 total locally): comment rules, copy step, privacy notes, worker routing. Live read-only comment lookup. CI green on main at `3a5e060`.
- Left: unit tests per action (from T01), sandbox test T10 (max 5 issues), two-way test after T11, MCP test after T13.

## Ideas to add later
- Weekly client summary comment on each linked project.
- A "pause link" switch per client.

## Hosting
Render (Pro plan). Services: `router-web`, `router-worker`, `router-reconcile`, `router-db`. Runbook: `docs/render.md`.
