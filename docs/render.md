# Runbook: Render

Status: live since 2026-12-03 (T09). Region: singapore. Test mode OFF since 2026-12-03 (`ROUTER_TEST_MODE=0`, operator yes, for real Especia work); the `internal` rule, no deletes and the write caps stay on.
Plans: web and worker `starter` (0.5 CPU, 512 MB, 7 USD per month each), Postgres `basic_256mb` with 1 GB (about 6.30 USD per month).

## Services
| Name | Render id | Type | Start command | Notes |
|---|---|---|---|---|
| `router-web` | `srv-dc8p1m5g1s2s73alkfhg` | Web service | `pnpm start:web` | URL `https://router-web-f0f7.onrender.com`. Pre-deploy: `pnpm db:migrate`. Health: `/healthz` |
| `router-worker` | `srv-dc8p1n29lscs738tqptg` | Background worker | `pnpm start:worker` | Runs jobs; retries after 1, 5 and 15 minutes |
| `router-db` | `dpg-dc8p17ifngtc739n3dgg-a` | Postgres | none | Links, jobs, sync log |
| catch-up | inside `router-worker` | every 15 min | `pnpm reconcile` for a manual run | T16: no separate cron service (no extra cost) |

Build command on both services: `corepack enable && pnpm install --frozen-lockfile`. Branch `main`, auto deploy on push.
All are described in `render.yaml`. The services were created through the Render API, not as a Blueprint sync; keep `render.yaml` in step with the dashboard by hand.
The same Render account runs other live services (outreach, alexreview, omnichy, whatsapp agent, codeverity). Only touch services named `router-*`.

## Env vars (names only, values in the Render dashboard and in `.env` on the dev PC)
- `NODE_VERSION=22`
- `DATABASE_URL` (internal URL of `router-db`; the dev PC `.env` holds the external URL)
- `ROUTER_TEST_MODE` (`0` since 2026-12-03, operator yes; set `1` to go back to test mode)
- Per workspace: `LINEAR_CLIENT_ID_<SLUG>`, `LINEAR_CLIENT_SECRET_<SLUG>`, `LINEAR_WEBHOOK_SECRET_<SLUG>` (set for `MARKEYE` and `ESPECIA` on both services)
- `MCP_BEARER_TOKEN` on `router-web` only (hosted MCP, set 2026-12-03, 48 characters; see `docs/mcp.md`)
- `ALERT_WEBHOOK_URL` on `router-worker` (T17, Slack incoming webhook). Not set yet: alerts go to the worker log as `alert.not_configured`.
- `RENDER_SERVICE_ID` is set by Render itself; the worker uses it for the log link in alerts.
- Never on Render: `LINEAR_KEY_<SLUG>` (personal keys) and `RENDER_API_KEY`.

## Webhook per workspace
| Workspace | Linear webhook id | URL | Resources |
|---|---|---|---|
| markeye | `a2c674f9-4cf9-4e06-970e-b28bbc384353` | `https://router-web-f0f7.onrender.com/webhooks/linear/markeye` | Issue, Comment, Project, Document, ProjectUpdate |
| especia | `c4f104ef-ca82-4aff-ae69-0813f57b1ed5` | `https://router-web-f0f7.onrender.com/webhooks/linear/especia` | Issue, Comment, Project, Document |

Document added on 2026-12-03 for T22 (`webhookUpdate`). ProjectUpdate added on Markeye only on 2026-12-06 (project updates go hub to client only). Created on 2026-12-03 with the `webhookCreate` mutation and the personal admin key (`allPublicTeams: true`, label `Workspace Router`). The signing secret of each webhook is in `LINEAR_WEBHOOK_SECRET_<SLUG>`.
Private teams are not covered by `allPublicTeams`; a private team needs its own webhook.
New client: create the same webhook in the client workspace (Settings, API, Webhooks, or the mutation), then set its secret on both services.

## Operator commands (router:link)
`router-db` has an empty IP allow list, so it takes no connections from outside Render (checked 2026-12-03). Keep it that way.
Run `pnpm router:link ...` as a Render one-off job on `router-worker` (Render API `POST /v1/services/srv-dc8p1n29lscs738tqptg/jobs` with `startCommand`, or the dashboard). The job uses the service env vars; its output is in the job logs. `preview --dry-run` needs no database and also runs on the dev PC.

## Check it is live
- `https://router-web-f0f7.onrender.com/healthz` must return `{"ok":true,"store":"ok","workspaces":2}`.
- Worker logs at start: `bootstrap.workspace_recorded` for each workspace, then `worker.started` with `testMode: true`.
- Web logs on a webhook: `intake.queued` (good) or `intake.rejected` with an error class.
- Worker logs per job: `job.finished` with a status and outcome (for example `skipped` and `not_linked`).

## Checked on 2026-12-03
- First deploys of commit `fdc982b` live on both services; migration ran in pre-deploy.
- Health check returned ok with 2 workspaces.
- A synthetic webhook with a wrong signature got HTTP 401 (`SignatureError`); a correctly signed one got HTTP 200, was queued and the worker skipped it as `not_linked`. No Linear write.
- Real Linear deliveries: closing MARKEYE-182 and its comment in Markeye arrived as an Issue job and a Comment job; both were skipped as not linked. No Linear write.
- Every push to `main` redeploys both services, docs pushes too.
