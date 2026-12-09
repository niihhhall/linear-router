/**
 * Starts `router-worker`: loads config, opens Postgres, records workspaces, runs jobs until stopped.
 * Run: `pnpm start:worker` (Render) or `pnpm dev:worker` (this PC, reads `.env`).
 */

import { recordWorkspaces } from "../actions/bootstrap.js";
import { ConfigError } from "../domain/errors.js";
import { createWebhookAlerts } from "../services/alert-webhook.js";
import { loadConfig } from "../services/config.js";
import { createJsonLog } from "../services/json-log.js";
import { createLinearPorts } from "../services/linear.js";
import { createNotionPort, notionPageId } from "../services/notion.js";
import { createPostgresStore } from "../services/postgres-store.js";
import { runReconcileLoop } from "./reconcile-loop.js";
import { runWorker } from "./run-jobs.js";

const log = createJsonLog();

async function main(): Promise<void> {
  const { registry, guardrails } = loadConfig();
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (databaseUrl === "") throw new ConfigError("DATABASE_URL is empty or missing");

  const store = createPostgresStore(databaseUrl);
  const ports = createLinearPorts(registry);
  const results = await recordWorkspaces({ registry, ports, store, log });
  log.info("worker.started", {
    recorded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    testMode: registry.isTestMode(),
  });

  const controller = new AbortController();
  const stop = (signal: string) => {
    log.info("worker.stopping", { signal });
    controller.abort();
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));

  const alerts = createWebhookAlerts({
    url: process.env.ALERT_WEBHOOK_URL ?? null,
    log,
    logUrl: process.env.RENDER_SERVICE_ID
      ? `https://dashboard.render.com/worker/${process.env.RENDER_SERVICE_ID}/logs`
      : null,
  });
  // Client dashboards in Notion: on when both env vars are set, else off (no Notion jobs).
  const notionToken = (process.env.NOTION_TOKEN ?? "").trim();
  const notionParent = (process.env.NOTION_PARENT_PAGE_URL ?? "").trim();
  const notion =
    notionToken && notionParent
      ? { port: createNotionPort({ token: notionToken }), parentPageId: notionPageId(notionParent) }
      : undefined;
  log.info("worker.notion", { enabled: notion !== undefined });
  const deps = { registry, ports, store, guardrails, log, alerts, ...(notion ? { notion } : {}) };
  // Jobs and the 15 minute catch-up (T16) run side by side until stopped.
  await Promise.all([
    runWorker(deps, { signal: controller.signal }),
    runReconcileLoop(deps, { signal: controller.signal }),
  ]);
  await store.close();
  log.info("worker.stopped", {});
}

main().catch((err: unknown) => {
  log.error("worker.failed", {
    errorClass: err instanceof Error ? err.name : "unknown",
    message: err instanceof ConfigError ? err.message : null,
  });
  process.exit(1);
});
