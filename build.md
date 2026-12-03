# Build status: Linear Workspace Router

Last updated: 2026-12-03.

## Where we are
| Phase | Tasks | State |
|---|---|---|
| 1. One-way sync, Markeye to one test client, on Render | T01 to T10, MARKEYE-197 | Code complete (T01 to T08, MARKEYE-197). T09 Render deploy done, live with test mode on. T10 first real test next |
| 2. Two-way sync | T11, T12, T22, T23 | Next after T10 |
| 3. MCP router for Kiro | T13 to T15 | Later |
| 4. Hardening and real clients | T16 to T21, T19 last | Later |

## What is built (plain words)
1. **Registry** (T02): reads `config/workspaces.yaml` and `config/guardrails.yaml`. Fails closed on a missing workspace or secret. Limits can only be tightened.
2. **Router identity** (MARKEYE-197): in every workspace the router acts as the Linear OAuth app `Workspace Router`, never as the operator. It gets a 30 day app token itself.
3. **Linear service** (T03, T06, T07, T08): one connection per workspace; waits when Linear's rate limit is near; writes are blocked by test mode and never repeated after a network error.
4. **Database** (T04): workspaces, links, matching ids, jobs and the sync log, with rules in the database (one job per webhook, one live link per project, no client mixing, no text in the log).
5. **Webhook door** (T05): `POST /webhooks/linear/:workspace` checks the signature and the 60 second window, stores one job and answers at once. `GET /healthz`.
6. **Linking** (T06): `pnpm router:link` shows a match plan, proposes a link and confirms only the exact plan shown. A `client:<slug>` label on a Markeye project makes a proposal.
7. **Issue sync out** (T07): the worker copies issues into the linked client project, writes only on change, closes the copy (Canceled plus a note) when an issue is deleted, archived, moved out or marked internal, and never deletes.
8. **Comment sync out** (T08): comments copy with a `From <name>:` line; `[internal]` comments never leave Markeye; a deleted or newly internal comment has its copy replaced by a note.
9. **Safety everywhere**: test mode (writes only to Especia, max 5 issues per link), 50 writes per job, 500 writes per hour per client workspace, echo guard, retries after 1, 5 and 15 minutes.

## What it does for the operator
1. You work in Markeye as usual.
2. You add the project label `client:<slug>` to a project, or run `pnpm router:link propose`.
3. You check the plan and confirm it.
4. Issues and comments copy to that client's workspace by themselves.
5. Anything marked `internal` stays in Markeye only.
6. From Phase 2, client changes come back to Markeye. From Phase 3, Kiro works in any workspace through one MCP tool.

## What is left
- T10 first real test in Especia: exact plan first, max 5 issues, operator yes, test data removed after.
- Phase 2 (T11, T12, T22, T23): sync back, project details and milestones, documents, cycles. Decide first how test mode may write to the hub (see build-queue Housekeeping).
- Phase 3 (T13 to T15): MCP router for Kiro, local and hosted.
- Phase 4 (T16 to T18, T20, T21, then T19): catch-up job, alerts, add-client command, client GitHub copy and commit links, first real client.

## Future build
- Each new client: create the Workspace Router app in the client workspace, add one entry to `config/workspaces.yaml`, set the env vars on Render (T18 makes this one command).
- Possible later: a small page that shows link health; other hubs besides Markeye.

## Tests
- Unit tests: 324 pass locally (`pnpm test`), covering every module listed in `.kiro/steering/codemap.md`.
- Postgres: the store contract (25 tests) runs on a throwaway Postgres 17 in CI on every push; `pnpm db:migrate` runs there too.
- Live, read-only (`pnpm test:live`, dev PC, needs `.env`): both workspaces act as `Workspace Router`; teams, team context, issue and comment lookups work. Last run 2026-12-03.
- Read-only dry run: `Especia Build Updates` with `Especia - Build Updates`, team ESP, 0 issues on each side.
- Render (T09, 2026-12-03): health ok with 2 workspaces; a wrong signature gets 401; a signed synthetic webhook is queued and the worker skips it as `not_linked`; real Markeye deliveries (issue and comment) arrive and are skipped as not linked.
- Not tested yet: a real write to Linear (T10), two-way sync (Phase 2), MCP (Phase 3).

## Known limits
- A crash between creating an issue in Linear and saving its match can make a duplicate on retry.
- A sub-issue gets its parent link only when the parent was copied first.
- Thread replies are copied as normal comments.
- Test mode blocks every write to Markeye; Phase 2 needs a rule for hub writes in tests.

## Ideas to add later
- Weekly client summary comment on each linked project.
- A "pause link" switch per client.

## Hosting
Render (Pro plan). Services: `router-web` (web), `router-worker` (worker), `router-db` (Postgres), live since 2026-12-03 at `https://router-web-f0f7.onrender.com`; `router-reconcile` (cron) comes with T16. Runbook with ids and webhooks: `docs/render.md`.
