# Runbook: MCP router for Kiro (Phase 3)

One MCP server that works in every registered Linear workspace. Every tool takes a `workspace` slug (`markeye`, `especia`, later each client) and acts in that workspace only, as the Workspace Router app.

## Two ways to run it
| | Hosted (use this) | Local |
|---|---|---|
| Where | `router-web` on Render, `https://router-web-f0f7.onrender.com/mcp` | This PC, `pnpm mcp` (stdio) |
| Login | `Authorization: Bearer <MCP_BEARER_TOKEN>` | App credentials in `.env` |
| Link tools, `sync_status`, `resync` | Yes | No: the database takes no outside connections |
| Changes copied to the linked workspace | Yes (follow up job) | No: the tool says "not queued" |

## Not connected to Kiro (operator decision, 2026-12-03)
The sync does not need MCP: changes in a linked project travel by Linear webhooks to the router on Render. The operator keeps his Kiro MCP config exactly as it is (`apollo`, `linear`). Do not add `workspace-router` to any Kiro MCP config, and do not edit `~/.kiro/settings/mcp.json`, unless he asks for it.

If he asks later, he adds it himself in the Kiro MCP panel: URL `https://router-web-f0f7.onrender.com/mcp`, header `Authorization` with `Bearer <MCP_BEARER_TOKEN from .env>`.

## Tools
| Tool | What it does | Writes |
|---|---|---|
| `list_workspaces` | Slugs, roles, test flag, live links | No |
| `list_teams` | Teams of one workspace | No |
| `list_projects` | Up to 100 projects of one workspace | No |
| `list_issues` | Issues of one project (id or exact name) | No |
| `get_issue` | One issue by id | No |
| `create_issue` | New issue (team key, project, title, optional description, priority, state name) | Yes |
| `update_issue` | Title, description, priority or state of one issue | Yes |
| `save_comment` | New comment on one issue | Yes |
| `update_project` | Summary or body of one project | Yes |
| `link_client_project` | Step 1: plan only. Step 2: `confirm: true` with `link_id` and `plan_hash` runs that exact plan | Step 2 only |
| `unlink_client_project` | Stop syncing a link (`confirm: true`). Nothing in Linear changes | Database only |
| `sync_status` | Links, or one link's mapped counts and last log rows | No |
| `resync` | Queue a full sync of one active link (`confirm: true`) | Yes, by the worker |

## Rules the tools keep
- Unknown workspace: `ConfigError`. Every error comes back as its class, the message and one fix line.
- Test mode (on until go live): writes only to workspaces with `test: true`, and to Markeye only inside the project `Router Test`.
- A write made through MCP is done by the router's app user, so its webhook is skipped by the echo guard. The tool queues a `RouterFollowUp` job and the worker copies the change to the linked workspace with all the sync rules (internal stays in the hub, caps, conflict rule).
- `resync` refuses more issues than the hourly write cap.

## Token
- `MCP_BEARER_TOKEN` (48 characters) lives in `.env` on this PC and on `router-web` on Render. Never in git, chat or logs.
- Shorter than 32 characters or missing: `/mcp` answers 503 (fails closed).
- To rotate: put a new value in `.env`, set it on `router-web` (Render dashboard, Environment), and redeploy.

## Checked on 2026-12-03
- Local: 13 tools; `list_projects` read 6 Markeye projects and 1 Especia project; unknown workspace gives `ConfigError`; link tools say they need the hosted MCP.
- Hosted: no token gives 401; with the token the same reads work, and `sync_status` and `list_workspaces` read the database.
- Hosted `unlink_client_project` unlinked the old T10 test link (`23165614`); `liveLinks` is 0 for both workspaces.
