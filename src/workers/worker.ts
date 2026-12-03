/**
 * Starts `router-worker`: loads config, opens Postgres, records workspaces, runs jobs until stopped.
 * Run: `pnpm start:worker` (Render) or `pnpm dev:worker` (this PC, reads `.env`).
 */

import { recordWorkspaces } from "../actions/bootstrap.js";
import { ConfigError } from "../domain/errors.js";
import { loadConfig } from "../services/config.js";
import { createJsonLog } from "../services/json-log.js";
import { createLinearPorts } from "../services/linear.js";
import { createPostgresStore } from "../services/postgres-store.js";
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

  await runWorker({ registry, ports, store, guardrails, log }, { signal: controller.signal });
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
