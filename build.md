# Build status: Linear Workspace Router

Last updated: 2026-12-03.

## What we build now
T01 repo scaffold is done (PR 1). The repo has the checks, CI and the code map. Next code task: T02 registry (reads `config/workspaces.yaml` and `config/guardrails.yaml`, fails closed).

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
- Left: unit tests per action (from T01), sandbox test T10 (max 5 issues), two-way test after T11, MCP test after T13.

## Ideas to add later
- Weekly client summary comment on each linked project.
- A "pause link" switch per client.

## Hosting
Render (Pro plan). Services: `router-web`, `router-worker`, `router-reconcile`, `router-db`. Runbook: `docs/render.md`.
