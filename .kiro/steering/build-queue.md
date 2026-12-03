---
inclusion: always
---
# Build queue (source of truth after any chat summary)

Set by the operator on 2026-11-02. Linear (project `Workspace Router`, `P-MARKEYE-11`, team `MARKEYE`) and this file are the record. If a chat summary and this file disagree, this file and Linear win. Read this file at the start of every session and after every summary, then tell the operator which item is next.

Reminder for every session: the operator chose Option 2 (build our own sync) on 2026-11-02. Hosting is Render (Pro plan). Do not drop items. Do not create or cancel Linear issues unless the operator says so.

## Status on 2026-12-03 (read this first)
- Phase 1 code is complete: T01 to T08 and MARKEYE-197 (router identity) are done, CI green on `main`, 324 unit tests locally plus 25 Postgres tests in CI plus 5 read-only live checks.
- T09 Render deploy is DONE (about 20 USD per month: `router-web` 7, `router-worker` 7, `router-db` about 6.30). The router is live at `https://router-web-f0f7.onrender.com` with test mode on.
- T10, the first real test in Especia, PASSED on 2026-12-03 (first real router writes); test data cleaned up. PHASE 1 IS CLOSED.
- Fast plan (operator "go", 2026-12-03): Wave 1 shared groundwork (conflict rule, two-way echo guard, worker job-type registry, reserved migration numbers), then Wave 2 runs 4 lanes in parallel worktrees: lane 1 T11 then T12; lane 2 T22, T23; lane 3 T13, T14, T15; lane 4 T18, T17, T20, T21, then T16. Lanes land on `main` one at a time after rebase and green checks. Wave 3: one combined real test in Especia (2 to 3 planned runs, max 5 issues each, operator yes first). Wave 4: T19.
- Defaults taken because "go" came without answers (change any time): test mode allows hub writes only inside a hub project named `Router Test`; alerts go to the generic `ALERT_WEBHOOK_URL` (destination still open); the T16 cron service is described in `render.yaml` but not created until operator yes; the late-internal privacy behavior stays as is (copy closed, not blanked) until the operator decides.
- Lanes do not edit `build.md`, `build-queue.md` or `README.md`; the orchestrator updates them. Lanes make no Linear writes in tests and no Render changes.
- Operator 2026-12-03: "do this without workflow". The agent does the work directly in this session, one step and one commit at a time, no workflows, unless he asks again.
- WAVE 1 DONE 2026-12-03 (commits `2f88c83` to `514644d`, CI green, live on Render, 355 tests):
  - `src/domain/conflict.ts`: `resolveFields(hub, client)`, newest `updatedAt` wins per field, equal time hub wins, conflict note without values.
  - `src/domain/echo.ts`: `isRouterActor`, `matchesLastWrite(last, side, hash)`, `echoReason`.
  - `src/workers/job-handlers.ts` plus `src/workers/handlers/index.ts`: a new job type is one module plus one import and one list line in its lane section (`kind: "webhook"`, `type`, `side`, `handle`). The worker skips the router's own actor on both sides before any handler.
  - Test mode: `registry.assertWriteAllowed(slug, { hubProjectName })` allows hub writes only in `Router Test`; `src/services/linear.ts` checks it again right before every hub write.
  - Migration numbers reserved in `db/migrations/README.md`: 0002 lane 1, 0003 lane 2, 0004 lane 3, 0005 lane 4.
- PHASE 2 CODE DONE 2026-12-03 (T11, T12, T22, T23), 406 unit tests, 8 read-only live checks. Real Linear test of Phase 2 waits for Wave 3 (operator yes to an exact plan, max 5 issues per run).
- PHASE 3 DONE 2026-12-03 (T13, T14, T15): MCP router live at `https://router-web-f0f7.onrender.com/mcp` (bearer `MCP_BEARER_TOKEN`), local `pnpm mcp`. 13 tools, runbook `docs/mcp.md`. NOT connected to Kiro, by operator decision 2026-12-03: sync runs by webhooks, MCP is not needed; keep his Kiro MCP config exactly as it is and never add `workspace-router` unless he asks. 420 unit tests.
- Next: Phase 4 (T16 to T18, T20, T21, then T19) or the Wave 3 real test of Phase 2, as the operator says.
- T11 design notes for later lanes: `entity_map.last_fields` holds `{ hub, client }` field snapshots (see `src/domain/two-way.ts`); a mapping with `lastWrittenSide: "hub"` is client origin (its hub copy never goes out); `HUB_CLOSED_HASH` marks a hub issue closed because the client removed its copy; hub writes call the `Router Test` check (`assertHubWrite`) before writing.
- Git-ignored helpers in `.agents/`: `render-job.mts` (runs a command as a Render one-off job on `router-worker`), `router-logs.mts` (prints router events since a time), `render-ids.json`.
- Then Phase 2: T11 sync back, T12 project details and milestones, T22 documents, T23 cycles. The open test mode decision for T11 is under Housekeeping.
- No real write to Linear has happened yet. Every write so far ran against a fake Linear in tests.

## How to resume after a lost chat
1. Read this file, then `build.md`, then `.kiro/steering/codemap.md` (generated list of every module and test).
2. Check Linear project `Workspace Router` (`P-MARKEYE-11`): the issue marked In Progress is the current item.
3. Run `pnpm install`, `pnpm test`, `pnpm test:live` (read-only, needs `.env`) to see the state.
4. Tell the operator in 5 lines where things stand and which item is next, then wait for his yes.

## Working rules learned in this build
- No PRs for this repo (operator 2026-12-03, see `linear.md`): small commits straight to `main` after lint, types, tests, dash, code map and env checks pass; then wait for CI on `main`.
- Run file edits and commits one after the other, never in the same parallel batch: twice an edit and a commit raced.
- PowerShell edit helpers keep going after a failed anchor; check what landed before going on. Backticks in PowerShell strings break TypeScript template strings: edit those files with the file tools.
- The Linear SDK `LinearClient` drops the key when given a custom `fetch`; the service uses `LinearGraphQLClient` and sets the header itself.
- Linear writes are never repeated after a network or server error (they may have run); only after a rate limit or a rejected token.
- The operator wants plain words, short sentences, answer first, Weak points at the end, and no en or em dashes anywhere.

## Order
| # | Item | Linear | Note |
|---|---|---|---|
| 0 | Docs and steering set up | none | DONE 2026-12-03: steering, spec, skills, build.md, README, CONTEXT, runbooks pushed to main of `niihhhall/linear-router` (private). Linear project and 21 issues created |
| 1 | T01 Repo scaffold | MARKEYE-174 | DONE 2026-12-03: PR 1 merged by operator as `d3cbbc3`, CI green on main. Tested: lint, types, 31 unit tests, dash, code map and env checks. Open edge: no local gitleaks pre-commit hook (gitleaks not installed on the PC); CI runs it |
| 2 | T02 Registry | MARKEYE-175 | DONE 2026-12-03: PR 2 merged by operator as `d029931`, CI green on main. Tested: 45 new unit tests (76 total); real `.env` check: both keys found, test mode blocks markeye and allows especia |
| 3 | T03 Linear service | MARKEYE-176 | DONE 2026-12-03: PR 3 merged by operator as `6b864ff`, CI green on main. Tested: 28 new unit tests (104 total), `pnpm test:live` read-only: each key opens its own workspace. Fixed: SDK dropped the key with a custom fetch |
| 4 | T04 Database | MARKEYE-177 | DONE 2026-12-03: PR 5 merged by the agent on operator order as `b0c6d94`, CI green on main. Tested: store contract on memory (local) and on Postgres 17 in CI (25 tests), `pnpm db:migrate` ran `0001_init.sql` in CI. 150 tests locally |
| 5 | T05 Webhook intake | MARKEYE-178 | DONE 2026-12-03: commit `a74054b` on main, CI green. Tested: 36 new unit tests (signature, replay window, size limit, unknown workspace, missing secret, dedupe, store down, no text in logs, raw body check over HTTP, health check, workspace bootstrap refuses a non-app identity). Not yet tested with a real Linear webhook: needs the public URL (T09) |
| 6 | T06 Link | MARKEYE-179 | DONE 2026-12-03: commits `21d26a4`, `bf56779`, `97c7905`, `bb43e26` on main, CI green. Tested: 41 new unit tests (match plan, Linear reads and createProject, propose, preview, confirm with plan hash, test mode and caps before writes, rerun after a stop, label trigger, command); live read-only: dry run of `Especia Build Updates` with `Especia - Build Updates` (0 issues each). Open edges: the worker loop that runs copy jobs and the label trigger comes with T07; a real confirm needs the Render database (T09) |
| 6a | Router identity for the echo guard | MARKEYE-197 | DISCOVERED 2026-12-03 in T03 live check: both keys act as the operator, so the actor echo guard would skip his own changes. DECIDED 2026-12-03: option 1, one Linear OAuth app `Workspace Router` per workspace, client credentials token (app actor, 30 days, no refresh). Apps created in Markeye and Especia, both checked 2026-12-03 (viewer `Workspace Router`, app user). DONE 2026-12-03: PR 4 merged by operator as `9aa2118`, CI green on main. Tested: 118 unit tests (14 new for the token flow); `pnpm test:live`: markeye and especia act as `Workspace Router` (app) |
| 7 | T07 Issue sync out | MARKEYE-180 | DONE 2026-12-03: commits `c4bf1a4`, `c124db6`, `d62b134`, `97990cf`, `149fb9b`, `26a4c66` on main, CI green (Postgres counters included). Tested: 58 new unit tests (field mapping, Linear issue reads and writes, copy step with caps, test mode, close and reopen the mirror, worker dispatch, echo guard, retries 1, 5, 15 min); live read-only team context for ESP in markeye and especia. Open edges: no real write yet (T10); a crash between creating an issue and saving its mapping can make a duplicate on retry; sub-issues get their parent only when the parent was copied first |
| 8 | T08 Comment sync out and privacy | MARKEYE-181 | DONE 2026-12-03: commits `677371d`, `f3a5300`, `32d0df3`, `3a5e060` on main, CI green. Tested: 23 new unit tests (internal prefix, From line, copy, update, hide on delete or internal, never delete, skip on internal or unmirrored issues, caps, test mode, worker routing); live read-only comment lookup. Known limit: thread replies are copied as normal comments |
| 9 | T09 Render deploy | MARKEYE-182 | DONE 2026-12-03: `router-web` (`https://router-web-f0f7.onrender.com`), `router-worker`, `router-db` live in singapore, test mode on, ids in `docs/render.md`. Webhooks created in Markeye and Especia (Issue, Comment, Project), secrets on both services. Tested: health ok with 2 workspaces; wrong signature gets 401; signed synthetic webhook queued and skipped as `not_linked`; real Linear deliveries from Markeye (an issue change and a comment) arrived and were skipped as not linked. Commits `fdc982b`, `8f2b532` |
| 10 | T10 Sandbox test | MARKEYE-183 | DONE 2026-12-03: test PASSED; test data moved to the Linear trash with operator yes (a hub delete canceled its copy with a note, no delete). Details: (operator yes to the plan). Link `23165614-7275-4663-9162-3878f387758e`: Markeye `Router Test` (`P-ESP-12`) to Especia `Router Test` (`205a16e3-2724-4527-83a8-e8dcf9328e0e`). Copied A and B, skipped C and the `[internal]` comment, rename updated, B internal closed its copy. Results in `build.md`. Left: remove test data (Markeye ESP-1, ESP-2, ESP-3 and project; Especia ESP-5, ESP-6 and project) after operator yes. Keep the new Markeye workspace label `internal` |
| 11 | T11 Sync back | MARKEYE-184 | DONE 2026-12-03 (code): commits `715c419`, `7d35eb1`, `8ba958c`, `a007fca`, CI green, live on Render (migration `0002_two_way.sql` ran). Client issue changes (title, description, priority, estimate, due date, state) and client comments come back to Markeye; per field conflict rule both ways with the sync log; the way out no longer overwrites a pending client edit; a client delete or move out closes the hub issue (Canceled plus note); hub copies of client comments never go back out. 380 unit tests. Real test in Wave 3. Not in T11: new client issues, labels, assignee and parent coming back |
| 12 | T12 Project details and milestones | MARKEYE-185 | DONE 2026-12-03 (code): commits `774ad87`, `f2b546a`, `d8b97a0`, CI green, live (migration `0003_phase2.sql` adds entity `project`). Project status, summary, body and milestones both ways, per field conflict rule; new milestones created on the other side; removed or newly `[internal]` milestones get `[Removed] ` on the copy; an `internal` hub project never syncs. Trigger: Project webhooks from both sides. Open edge: Linear may send no webhook for a milestone only edit; the next Project change or the T16 catch-up picks it up. Not in T12: an issue's milestone on its copy |
| 12a | T22 Documents sync | MARKEYE-195 | DONE 2026-12-03 (code): documents of a linked project both ways (title, content); `[internal]` hub documents never leave; a removed original marks the copy `[Removed] ` (client copy of a newly internal document also loses its text); a removed copy leaves the original alone. Webhooks in Markeye and Especia now also send `Document`. Live check found `document(id)` fails on an unknown id; reads use a filter now |
| 12b | T23 Cycles sync | MARKEYE-196 | DONE 2026-12-03 (code): copies go into the client team cycle with the same days (same name first), else the client cycle holding the hub cycle start; hub issue leaves its cycle, the copy leaves too. CHANGED from R27: the Linear API has no cycle create (checked 2026-12-03), so a missing cycle is not created; the copy keeps its cycle and `sync.cycle_no_match` is logged. A client team with cycles off is left alone. Especia team ESP has cycles off today |
| 13 | T13 MCP server | MARKEYE-186 | DONE 2026-12-03: commit `f8abc5a`, CI green. `src/mcp/{tools,server,stdio}.ts`, `@modelcontextprotocol/sdk` 1.32.2. Workspace tools `list_teams`, `list_projects`, `list_issues`, `get_issue`, `create_issue`, `update_issue`, `save_comment`, `update_project`; MCP writes queue a `RouterFollowUp` job so the change syncs despite the echo guard. Tested: local stdio against real Linear (read only). Not in T13: repo path instead of slug (needs T20) |
| 14 | T14 MCP link tools | MARKEYE-187 | DONE 2026-12-03: `list_workspaces`, `link_client_project` (plan, then `confirm` with `link_id` and `plan_hash`), `unlink_client_project`, `sync_status`, `resync` (queues copy jobs plus `RouterSyncProject`). Need the database: hosted only. Used for real: unlinked the old T10 test link `23165614` |
| 15 | T15 Hosted MCP | MARKEYE-188 | DONE 2026-12-03: `/mcp` on `router-web`, stateless Streamable HTTP, bearer token checked in constant time, fails closed (503) without a 32+ character token. `MCP_BEARER_TOKEN` set on `router-web` (48 characters, also in `.env`). Tested live: 401 without token, tools work with it. Not added to Kiro (operator decision) |
| 16 | T16 Catch-up cron | MARKEYE-189 | Phase 4 |
| 17 | T17 Failure alerts | MARKEYE-191 | Phase 4. Needs alert destination |
| 18 | T18 Add-client command | MARKEYE-190 | Phase 4 |
| 19 | T20 Client GitHub copy | MARKEYE-193 | Added by operator 2026-11-02. Needs client repo and deploy key per client |
| 20 | T21 Commit links | MARKEYE-194 | Added by operator 2026-11-02 |
| 21 | T19 First real client | MARKEYE-192 | Last |

## Waiting on the operator
1. Where alerts go (Slack channel or email), before T17.
2. Client list (slug for each client) before Phase 4. Known so far: `especia`.
3. Which hub project links to the Especia workspace for real (candidate: `Especia Build Updates` in Markeye with `Especia - Build Updates` in Especia; both empty on 2026-12-03).
4. Yes to the exact T10 test plan when it is ready.

## Keys (names only, values in `.env` on this PC)
- `LINEAR_CLIENT_ID_MARKEYE`, `LINEAR_CLIENT_SECRET_MARKEYE`: OAuth app `Workspace Router` in Markeye, checked 2026-12-03 (acts as the app).
- `LINEAR_CLIENT_ID_ESPECIA`, `LINEAR_CLIENT_SECRET_ESPECIA`: OAuth app `Workspace Router` in Especia, checked 2026-12-03 (acts as the app).
- `LINEAR_KEY_MARKEYE`, `LINEAR_KEY_ESPECIA` (personal keys): kept by operator decision 2026-12-03 for the agent only (read checks, setup work in Linear). The router never uses them; the registry rejects `api_key_env`. Never copy them to Render.
- `RENDER_API_KEY`: checked 2026-12-03, works (Render workspace Markeye, team). For the agent only: never copied to a Render service env. The account already runs 6 other live services (outreach, alexreview, omnichy, whatsapp agent, codeverity); the router only creates and changes services named `router-*`, and asks the operator before any create, change or delete.
- Test workspace: Especia (`especia`, `test: true`). Operator decision 2026-12-03: use Especia for tests, no separate sandbox workspace. Test mode limits still apply (max 5 issues, router-created test data is removed after each test with operator yes).

## Housekeeping
- Open decision before T11 (sync back): test mode blocks every write to the hub, because markeye has `test: false`. Phase 2 tests need a rule, for example: hub writes allowed only inside the hub project `Router Test`. Ask the operator when T11 starts.

## What is already done (so nobody asks the operator again)
Research (2026-11-02): the official Linear MCP connects one workspace at a time. No open-source Linear-to-Linear sync exists. Unito does it but is paid. SyncLinear (Linear to GitHub, MIT) is archived, used as a reference design only. Operator chose to build our own (Option 2), hosted on Render. 2026-12-03: operator said yes to the private repo `linear-router` and the Linear project in team `MARKEYE` (21 issues, later T22, T23 and the discovered MARKEYE-197). Decisions on 2026-12-03: Especia is the test workspace; the router acts as the OAuth app `Workspace Router` (client credentials) in every workspace; linking an existing client project matches issues by title with a plan the operator confirms (choice A, R28); documents and cycles sync added (T22, T23); no PRs, commits straight to `main`; personal Linear keys kept for the agent only.
