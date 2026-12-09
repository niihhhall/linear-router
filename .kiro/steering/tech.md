---
inclusion: always
---
# Tech

## Stack
- TypeScript (strict), Node 22 LTS, pnpm.
- Linear: `@linear/sdk` (GraphQL API), one client per workspace.
- MCP: `@modelcontextprotocol/sdk`. Local transport: stdio. Hosted transport: Streamable HTTP with a bearer token.
- Validation: `zod` for config, webhook bodies and tool input.
- Database: Render Postgres, plain SQL migrations in `db/migrations/`, client `postgres` (porsager).
- Web: `hono` with `@hono/node-server`. Scripts run with `tsx`.
- Tests: `vitest`. Lint and format: `biome`. Types: `tsc --noEmit`.
- Hosting: Render (Pro plan, operator has credits). Render is the default host for this and future builds.

## Render services (blueprint in `render.yaml`)
| Service | Type | Job |
|---|---|---|
| `router-web` | Web service | Webhook receiver `/webhooks/linear/:workspace`, health `/healthz`, hosted MCP `/mcp` (Phase 3) |
| `router-worker` | Background worker | Reads the job table, writes changes to the target workspace |
| `router-reconcile` | Cron job | Every 15 minutes, catch-up for missed webhooks (Phase 4) |
| `router-db` | Postgres | Workspaces, links, jobs, sync log, cursors |

## Layers (one direction only)
`domain` (pure models, field mapping, echo and conflict rules, no I/O) -> `adapters` (interfaces: LinearPort, StorePort, LogPort; AlertPort comes with T17) -> `services` (Linear SDK, Postgres, alerts) -> `actions` (one module per sync step) -> `workers` / `web` / `mcp`.

## Rules
1. Actions import adapters only, never `@linear/sdk` directly.
2. Idempotency key = `webhookDeliveryId` for intake, `linkId:entity:sourceUpdatedAt` for writes. A repeat is skipped.
3. Secrets come from env only. One OAuth app client id, one client secret and one webhook secret per workspace (the router acts as the app `Workspace Router`, never as a person), named in `config/workspaces.yaml` by env name, never by value.
4. Every webhook is verified (HMAC SHA-256 `Linear-Signature` over the raw body, timestamp within 60 seconds) before it is stored.
5. The webhook route only verifies, stores a job and returns 200. All Linear writes happen in the worker.
6. Echo guard: skip a webhook whose actor is the router's own API user, or whose content hash matches the last write for that link.
7. Conflict rule: newest `updatedAt` wins, per field. Every conflict is written to the sync log.
8. JSON logs with workspace slug, link id, entity id and step. Never log issue text, comment text or keys.
9. Respect Linear rate limits: read the rate limit headers, back off with jitter, never hardcode a limit.
10. One unit test per action, written first. Tests that call real Linear are marked `live` and never run in CI.
11. Every failure has a class (AuthError, ConfigError, SignatureError, LinearError, RateLimitError, MappingError, GuardrailError, NotionError). Each class has one fix line, used in alerts and `docs/troubleshooting.md`.

## Commands
- Install: `pnpm install`
- Tests: `pnpm test`
- Lint: `pnpm lint`
- Types: `pnpm typecheck`
- Code map: `pnpm codemap` (write) and `pnpm codemap:check` (exit 1 when stale)
- Repo checks: `pnpm check:dashes`, `pnpm check:env`. Format: `pnpm format`.
- Live checks (read-only, dev PC, `.env`): `pnpm test:live`.
- Database: `pnpm db:migrate` (needs `DATABASE_URL`).
- Web: `pnpm dev:web` (this PC) and `pnpm start:web` (Render). Worker: `pnpm dev:worker` and `pnpm start:worker`.
- Links: `pnpm router:link preview --dry-run ...`, `propose`, `preview <link id>`, `confirm <link id> --plan <hash>`.
- Later: `pnpm mcp` (T13), `pnpm start:reconcile` (T16).

## Workflow plans
The plan step writes plan.md in the task's .agents/tasks/<id>/ folder listing files to change, files to read, tests to add and the order. Later steps read plan.md, codemap.md and only the listed files; they do not explore the repo again unless the plan is wrong (then update plan.md first).

## Reference design
SyncLinear (`calcom/synclinear.com`, MIT, archived June 2025) syncs Linear with GitHub. We copy ideas only (label trigger, one webhook route, link table, echo guard). We do not fork or copy its code.
