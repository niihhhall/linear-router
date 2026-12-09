# Build status: Linear Workspace Router

Last updated: 2026-12-06.

## Where we are
| Phase | Tasks | State |
|---|---|---|
| 1. One-way sync, Markeye to one test client, on Render | T01 to T10, MARKEYE-197 | DONE 2026-12-03. Live on Render with test mode on; first real test in Especia passed |
| 2. Two-way sync | T11, T12, T22, T23 | Code done 2026-12-03, live on Render. Real Linear test in Wave 3 |
| 3. MCP router for Kiro | T13 to T15 | DONE 2026-12-03. Hosted at `/mcp` on router-web, local `pnpm mcp`. Runbook `docs/mcp.md` |
| 4. Hardening and real clients | T16 to T21, T19 last | Code done 2026-12-03 (T16, T17, T18, T20, T21). T19 first real client waits on the operator |

## What is built (plain words)
1. **Registry** (T02): reads `config/workspaces.yaml` and `config/guardrails.yaml`. Fails closed on a missing workspace or secret. Limits can only be tightened.
2. **Router identity** (MARKEYE-197): in every workspace the router acts as the Linear OAuth app `Workspace Router`, never as the operator. It gets a 30 day app token itself.
3. **Linear service** (T03, T06, T07, T08): one connection per workspace; waits when Linear's rate limit is near; writes are blocked by test mode and never repeated after a network error.
4. **Database** (T04): workspaces, links, matching ids, jobs and the sync log, with rules in the database (one job per webhook, one live link per project, no client mixing, no text in the log).
5. **Webhook door** (T05): `POST /webhooks/linear/:workspace` checks the signature and the 60 second window, stores one job and answers at once. `GET /healthz`.
6. **Linking** (T06): `pnpm router:link` shows a match plan, proposes a link and confirms only the exact plan shown. A `client:<slug>` label on a Markeye project makes a proposal.
7. **Issue sync out** (T07): the worker copies issues into the linked client project, writes only on change, closes the copy (Canceled plus a note) when an issue is deleted, archived, moved out or marked internal, and never deletes.
8. **Comment sync out** (T08): comments copy with a `From <name>:` line; `[internal]` comments never leave Markeye; a deleted or newly internal comment has its copy replaced by a note.
9. **Sync back** (T11, Phase 2): a client edit to a shared issue (title, description, priority, estimate, due date, state) or a client comment comes back to Markeye. When both sides change the same field, the newer change wins and the conflict goes to the sync log. A client delete closes the Markeye issue with a note, never a delete.
10. **Project details and milestones** (T12): status, summary, body and milestones of a linked project go both ways. A removed milestone gets `[Removed] ` on its copy.
11. **Documents** (T22): project documents go both ways. `[internal]` documents stay in Markeye; a removed document's copy gets `[Removed] `.
12. **Cycles** (T23): a copied issue goes into the client team's matching cycle. Linear's API cannot create cycles, so the router uses the client's existing cycles only.
13. **MCP router for Kiro** (T13 to T15): one MCP server for every workspace, hosted at `https://router-web-f0f7.onrender.com/mcp` with a bearer token, or local with `pnpm mcp`. Workspace tools (list, get, create, update, comment) and link tools (link, unlink, status, resync). Setup: `docs/mcp.md`.
14. **Catch-up** (T16): every 15 minutes the worker looks for changes no webhook delivered and syncs them.
15. **Alerts** (T17): a job that fails for good sends one Slack message with the cause and a fix line (once `ALERT_WEBHOOK_URL` is set).
16. **Add a client** (T18): `pnpm router:add-client --slug <slug>` checks and registers a new client workspace. Steps: `docs/add-client.md`.
17. **Client GitHub copy and commit links** (T20, T21): your repo's `main` can be copied to the client's repo, and commit links on copied issues point at the client repo. Steps: `docs/github-mirror.md`.
18. **Project updates** (2026-12-06, operator ask): the posts on a project's Activity tab copy Markeye to client only, with their health and a `Posted by <name>:` line (Linear shows the router app as author). Edits update the copy; `[internal]` updates stay in Markeye; a deleted or newly internal update leaves a note in the copy. Webhook resource `ProjectUpdate` on Markeye; resync and the 15 minute catch-up look at the 10 newest updates.
19. **Issue links and ids in copied text** (2026-12-06): links point at the copies with the copy's title in the address, so Linear shows the title; plain ids like `ESP-7` become the copy's id (in Especia, ESP-7 is another issue); ids with no copy go in code format so Linear does not link them. A text rules version in the content hash makes the next resync refresh old copies once, unless the client edited them.
20. **Client dashboards in Notion** (2026-12-09, operator ask): Markeye to Notion only, real time. Under the Notion page `Client Dashboard`, one page per linked project: At a glance (health, tasks done, target date), Needs your input (`Blocked` label), Latest update, Stages, Recent changes, and a Work board database shown as a board grouped by status like Linear (Backlog, To do, In progress, Done, Canceled). Each card: priority, stage, due date, the `Client:` line of the description as a summary, and a link to the client's Linear copy; inside, the description and comments. `internal` issues and `[internal]` comments never reach Notion; a card that turns internal or leaves is blanked to "Removed item". Every Linear sync step queues Notion jobs grouped in 10 and 20 second slots. Env `NOTION_TOKEN`, `NOTION_PARENT_PAGE_URL` on `router-worker`; migration `0007_notion.sql`. Moving a card in Notion is not saved to Linear. Premium layout (2026-12-09, commit `61a89de`): gradient cover; four KPI cards in a row (health, tasks done, in progress, target date); overall progress bar; an Overview charts block (four number cards, status donut, tasks by stage stacked by status, priority bars); collapsible sections (Needs your input, Latest update, Stages as a table with progress bars, Recent changes as a table); work board tabs Board, By stage, All tasks, Calendar. Cards: summary callout, collapsible Details and Comments. Rebuilds trash only blocks the router created (commit `89f470f`); blocks a person adds stay.
21. **Safety everywhere**: test mode (writes only to Especia, max 5 issues per link), 50 writes per job, 500 writes per hour per client workspace, echo guard, retries after 1, 5 and 15 minutes.

## What it does for the operator
1. You work in Markeye as usual.
2. You add the project label `client:<slug>` to a project, or run `pnpm router:link propose`.
3. You check the plan and confirm it.
4. Issues and comments copy to that client's workspace by themselves.
5. Anything marked `internal` stays in Markeye only.
6. From Phase 2, client changes come back to Markeye. From Phase 3, Kiro works in any workspace through one MCP tool.

## What is left
- Phase 2 (T11, T12, T22, T23): sync back, project details and milestones, documents, cycles. Decide first how test mode may write to the hub (see build-queue Housekeeping).
- Phase 3 (T13 to T15): MCP router for Kiro, local and hosted.
- Phase 4 (T16 to T18, T20, T21, then T19): catch-up job, alerts, add-client command, client GitHub copy and commit links, first real client.

## Future build
- Each new client: create the Workspace Router app in the client workspace, add one entry to `config/workspaces.yaml`, set the env vars on Render (T18 makes this one command).
- Possible later: a small page that shows link health; other hubs besides Markeye.

## Tests
- Unit tests: 446 pass locally (`pnpm test`), covering every module listed in `.kiro/steering/codemap.md`.
- Postgres: the store contract (25 tests) runs on a throwaway Postgres 17 in CI on every push; `pnpm db:migrate` runs there too.
- Live, read-only (`pnpm test:live`, dev PC, needs `.env`): both workspaces act as `Workspace Router`; teams, team context, issue and comment lookups work. Last run 2026-12-03.
- Read-only dry run: `Especia Build Updates` with `Especia - Build Updates`, team ESP, 0 issues on each side.
- Render (T09, 2026-12-03): health ok with 2 workspaces; a wrong signature gets 401; a signed synthetic webhook is queued and the worker skips it as `not_linked`; real Markeye deliveries (issue and comment) arrive and are skipped as not linked.
- T10 first real test (2026-12-03, test mode on, 3 hub issues, 2 copies). Hub project `Router Test` (`P-ESP-12`, team ESP) linked to Especia with plan hash `7b50d5e77a40`; the router created `Router Test` in Especia team ESP. Results, read back from Especia:
  - A (`ESP-1` in Markeye) copied as Especia `ESP-5` in about 2 seconds, created by `Workspace Router`. Rename copied as an update.
  - B (`ESP-3`) copied as Especia `ESP-6`. Its normal comment copied with a `From Nihal Mishra:` line. Its `[internal]` comment was skipped.
  - C (`ESP-2`, label `internal`) was never copied.
  - B marked `internal` later: the copy went to Canceled with a router note. Nothing was deleted.
  - Changes the router made in Especia came back as webhooks and were skipped (`client_side_later`, Phase 2 work); no loop.
  - Cleanup with operator yes: deleting A in Markeye made the router cancel its copy with a note, not delete it (no-delete rule, real run). Then all test items and both `Router Test` projects went to the Linear trash (30 days). No router errors. The link row `23165614` stays in the database pointing at the trashed projects (no unlink command until T14).
- Real use, 2026-12-06 (test mode off, link `a0c6c303`): the operator's project update `Status 2026-12-06` had not reached Especia (project updates were not synced). After the fix: copied with health On track and `Posted by Nihal Mishra:`, its ids pointed at the Especia copies (ESP-4 to ESP-16, ESP-7 to ESP-14). Resync refreshed 33 issue descriptions: links show titles, ESP-8 now links ESP-15 (T02) instead of a plain `ESP-5`. One copied comment re-synced by a follow-up job (ids ESP-14, ESP-37, ESP-9, ESP-10 now ESP-17, ESP-40, ESP-12, ESP-7). Unit tests: 466 pass.
- Notion dashboards, 2026-12-09: request shapes checked on a throwaway page first (page, database, board view, card, sections after the intro; page trashed after). Live: after one resync, dashboard `Especia Build Updates` built, 38 of 38 shared Markeye issues on the board in the right column, 0 failed jobs. Unit tests: 487 pass.
- Not tested yet: two-way sync (Phase 2), MCP (Phase 3).

## Known limits
- When a shared issue is marked internal later, its copy is closed but its title, description and already copied comments stay readable in the client workspace.
- The database takes no outside connections, so `pnpm router:link` runs as a Render one-off job on `router-worker` (see `docs/render.md`), not from the dev PC.
- A crash between creating an issue in Linear and saving its match can make a duplicate on retry.
- A sub-issue gets its parent link only when the parent was copied first.
- Thread replies are copied as normal comments.
- The router app must be a member of the client team, or Linear refuses label creation (fixed for Especia team ESP on 2026-12-06). A new Markeye label is created in the client when an issue that uses it syncs. Issue relations (blocks, related, duplicate) copy Markeye to client when both issues have copies (2026-12-06, 17 of 17 live); a relation removed in Markeye stays on the copies (no deletes), and adding a relation alone may reach the client only at the next change or resync.
- Project updates go Markeye to client only; a client edit of a copied update stays in the client workspace. Comments on project updates are not copied.
- Resync does not re-check comments: a comment copied under older text rules is refreshed only when it changes, or with a follow-up job.
- Test mode blocks every write to Markeye; Phase 2 needs a rule for hub writes in tests.

## Ideas to add later
- Weekly client summary comment on each linked project.
- A "pause link" switch per client.

## Hosting
Render (Pro plan). Services: `router-web` (web), `router-worker` (worker), `router-db` (Postgres), live since 2026-12-03 at `https://router-web-f0f7.onrender.com`; `router-reconcile` (cron) comes with T16. Runbook with ids and webhooks: `docs/render.md`.
