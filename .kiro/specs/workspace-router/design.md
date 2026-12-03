# Design: Linear Workspace Router

## Shape
Hub and spokes. Markeye is the hub. Each client has its own workspace (a spoke). A sync link joins one hub project to one mirror project in one client workspace.

```text
Linear webhook (hub or client)
  -> router-web: verify signature, store job, 200
  -> router-worker: load link -> privacy check -> echo check -> map fields -> cap check -> write to other side -> log
router-reconcile (every 15 min): compare linked projects, queue jobs for missed changes
Kiro -> MCP router (stdio local, or /mcp on Render) -> registry -> Linear client for that workspace
```

## Stage contract
Every action: `run(job: Job, ctx: Ctx) -> StepResult { ok, writes, skipped?, error? }`.

| Step | Module | Requirement |
|---|---|---|
| verify | `src/web/verify.ts` | R3 |
| intake | `src/actions/intake.ts` | R4 |
| link | `src/actions/link.ts` | R5 R6 R7 R28 |
| privacy | `src/domain/privacy.ts` | R10 |
| echo | `src/domain/echo.ts` | R13 |
| map | `src/domain/mapping.ts` | R8 R9 R15 |
| conflict | `src/domain/conflict.ts` | R14 |
| caps | `src/domain/caps.ts` | R18 R19 |
| write | `src/actions/write-issue.ts`, `write-comment.ts`, `write-project.ts` | R8 R9 R11 R12 R15 |
| reconcile | `src/workers/reconcile.ts` | R20 |
| alert | `src/actions/alert.ts` | R21 |

## Router identity (MARKEYE-197, decided 2026-12-03)
The router acts as a Linear OAuth app named `Workspace Router` in each workspace, not as the operator. It gets an app actor token with `grant_type=client_credentials` (`POST https://api.linear.app/oauth/token`, scope `read,write`, valid 30 days, no refresh token) and asks for a new one before expiry or after a 401. Writes show as the app, so the echo guard (R13) can tell router writes from the operator's. Env per workspace: `LINEAR_CLIENT_ID_<SLUG>`, `LINEAR_CLIENT_SECRET_<SLUG>`. One scope set everywhere: another scope set revokes the app's other tokens in that workspace. The router never uses personal API keys (the registry rejects `api_key_env`).

## Adapters
| Interface | Default service | Fallback |
|---|---|---|
| LinearPort | `@linear/sdk`, one client per workspace | none (fail closed) |
| StorePort | Render Postgres | in-memory store for unit tests |
| AlertPort | OPEN: Slack channel or email (operator to choose) | log only |

## Linking (T06)
A link joins one hub project id to one client project id. Names only help the operator find projects; they are never the key.
1. New client project: the hub project gets the project label `client:<slug>` (or the operator asks through MCP). The router proposes the link, the operator confirms, the router creates the mirror project and copies open issues within the caps (R5, R6).
2. Existing client project (R28, operator choice A on 2026-12-03): the operator names both projects. The router builds a match plan: open, non-internal issues matched by normalized title (trim, lowercase, spaces collapsed). The plan lists matched pairs, hub-only issues, client-only issues and titles used more than once. Nothing is written until the operator confirms. Then matched pairs go into `entity_map` without any write, hub-only issues are copied within the caps, client-only issues stay (Phase 2 copies them to the hub), and duplicate titles wait for the operator.
3. Example on 2026-12-03: hub project `Especia Build Updates` (team ESP in Markeye) and client project `Especia - Build Updates` (Especia workspace). The names differ, so the link uses the two project ids.

## Field mapping (hub to client, and back in Phase 2)
| Field | Rule |
|---|---|
| Title, description | Copy as is |
| State | Map by state type (backlog, unstarted, started, completed, canceled), then by name if the client team has a state with the same name |
| Priority, estimate, due date | Copy |
| Labels | By name; create the label in the client team if missing; never copy `internal` or `client:*` labels |
| Assignee | By email if that person is a member of the client workspace, else none |
| Comments | Copy with a first line `From <name>:`; skip `internal` |
| Attachments | Copy links only, not files |
| Sub-issues | Copy with parent link if the parent is mirrored |
| Delete or archive | Mirror goes to Canceled plus a comment (R11) |
| Project documents | Title and content (T22, R26). Title starting `[internal]`: not copied. Delete: title prefix `[Removed]` plus a note at the top |
| Cycle | Client team cycle with the same name, start and end date, created when missing (T23, R27). Team cycle settings are never changed; cycles off in the client team: MappingError |

OPEN (T22): check if Linear webhooks send document events. If not, the catch-up job (T16) finds document changes.

## Data tables (Postgres)
- `workspaces`: `slug` pk, `role` (hub, client), `linear_org_id`, `router_user_id`, `test` bool, `created_at`.
- `links`: `id` pk, `hub_project_id`, `client_slug`, `client_team_id`, `client_project_id`, `status` (proposed, active, paused, unlinked), `confirmed_by`, `created_at`.
- `entity_map`: `link_id`, `entity` (issue, comment, milestone, label, state, document, cycle), `hub_id`, `client_id`, `last_hash`, `last_written_at`, `last_written_side`. Unique (`link_id`, `entity`, `hub_id`) and (`link_id`, `entity`, `client_id`).
- `jobs`: `id` pk, `delivery_id` unique, `source_slug`, `type`, `action`, `payload` jsonb, `status` (queued, running, done, failed, skipped), `attempts`, `error_class`, `created_at`, `run_after`.
- `sync_log`: `id`, `job_id`, `link_id`, `step`, `result`, `error_class`, `conflict` jsonb (field names and timestamps only), `at`.
- `cursors`: `link_id`, `side`, `last_seen_updated_at`.

## Config
- `config/workspaces.yaml`: list of `{ slug, role, client_id_env, client_secret_env, webhook_secret_env, test }`. Real file is committed with env names only.
- `config/guardrails.yaml`: caps and test limits (loader rejects values looser than `guardrails.md`).
- Env names (in `.env.example` from T01): `DATABASE_URL`, `ROUTER_TEST_MODE`, `MCP_BEARER_TOKEN`, `ALERT_WEBHOOK_URL`, plus per workspace `LINEAR_CLIENT_ID_<SLUG>`, `LINEAR_CLIENT_SECRET_<SLUG>` and `LINEAR_WEBHOOK_SECRET_<SLUG>`.

## Routes
- `POST /webhooks/linear/:workspace`: intake (R3 R4).
- `GET /healthz`: db and registry check, no secrets.
- `POST /mcp`: hosted MCP, bearer token (Phase 3).

## MCP tools (Phase 3)
- `list_workspaces` (slugs, roles, link counts).
- `link_client_project { hub_project, client, confirm }`, `unlink_client_project { link_id, confirm }`.
- `sync_status { link_id? }`, `resync { link_id, confirm }`.
- Pass-through tools with a `workspace` argument: `list_issues`, `get_issue`, `save_issue`, `save_comment`, `list_projects`, `save_project`.

## Errors
| Class | Meaning | Fix line |
|---|---|---|
| ConfigError | Workspace, key or secret missing | Add the env var on Render and the entry in `config/workspaces.yaml` |
| AuthError | Linear rejected the app credentials or token | Check the Workspace Router app id and secret in that workspace and update the env vars |
| SignatureError | Webhook check failed | Check the webhook secret env var matches the one in Linear |
| RateLimitError | Linear rate limit hit | Wait; the worker retries with back off |
| MappingError | No matching state, team or field | Add the missing state or label in the client team, then `resync` |
| GuardrailError | Cap, privacy or test mode stopped a write | Read the log line; raise the cap only with operator yes |
| LinearError | Other Linear API error | Read the log line and retry with `resync` |

Retries: 3 with back off and jitter, then failed plus alert.

## Client GitHub copy (T20, T21)
```text
operator pushes to hub repo main
  -> GitHub Action client-mirror.yml (in the hub repo)
  -> git push to client repo main with CLIENT_DEPLOY_KEY (no force)
client repo -> Linear GitHub integration in the client workspace
router: hub issue gets a commit/PR link -> same link on mirror issue, address changed to client repo
```
- Registry field per client: `github_repo` (for example `acme/acme-app`) and `hub_repos` (hub repos that copy to it).
- Default: copy exactly, all folders, only `main`. Exact copy keeps commit ids the same, so commit links match (R25).
- OPEN: if a client must not see `.kiro/` or `.agents/`, those folders leave the copy, commit ids change, and T21 links fall back to the client repo home page. Operator decides per client.
- Only the operator pushes to a client repo. If the client repo has new commits, the push fails and the Action shows the error; it never overwrites.
- PR links: a PR lives in the hub repo only, so T21 copies commit links and skips PR links unless the client repo has a PR with the same branch.
