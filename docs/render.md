# Runbook: Render

Status: T09 in progress (2026-12-03). Plans: web and worker 0.5 CPU 512 MB (7 USD per month each), Postgres 0.1 CPU 256 MB with 1 GB (about 6.30 USD per month).

## Services
| Name | Type | Start command | Notes |
|---|---|---|---|
| `router-web` | Web service | `pnpm start:web` | Public URL gets the Linear webhooks |
| `router-worker` | Background worker | `pnpm start:worker` | Runs jobs: copies hub issues to client projects, label trigger; retries after 1, 5 and 15 minutes |
| `router-reconcile` | Cron job, every 15 min | `pnpm start:reconcile` | Phase 4 |
| `router-db` | Postgres | none | Holds links, jobs and sync log |

All are defined in `render.yaml` (Blueprint). Deploy from the `main` branch.

## Env vars (names only, set in the Render dashboard)
- `DATABASE_URL` (from `router-db`)
- `ROUTER_TEST_MODE` (set `1` until go-live)
- `MCP_BEARER_TOKEN` (Phase 3)
- `ALERT_WEBHOOK_URL` (Phase 4)
- Per workspace: `LINEAR_CLIENT_ID_<SLUG>`, `LINEAR_CLIENT_SECRET_<SLUG>`, `LINEAR_WEBHOOK_SECRET_<SLUG>`

## Webhook per workspace
In each Linear workspace: Settings, API, Webhooks, new webhook. URL: `https://<router-web URL>/webhooks/linear/<slug>`. Events: Issues, Comments, Projects, Project updates, Labels. Copy the signing secret into `LINEAR_WEBHOOK_SECRET_<SLUG>` on Render.

## Check it is live
- Open `https://<router-web URL>/healthz`. It must say ok for the database and the registry.
- In the Render worker logs, a test change must show `step=write result=ok`.
