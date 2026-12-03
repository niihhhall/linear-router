/**
 * Starts `router-web`: loads config, opens Postgres, records workspaces, serves the routes.
 * Run: `pnpm start:web` (Render) or `pnpm dev:web` (this PC, reads `.env`).
 */

import { serve } from "@hono/node-server";
import { recordWorkspaces } from "../actions/bootstrap.js";
import { ConfigError } from "../domain/errors.js";
import { loadConfig } from "../services/config.js";
import { createJsonLog } from "../services/json-log.js";
import { createLinearPorts } from "../services/linear.js";
import { createPostgresStore } from "../services/postgres-store.js";
import { createApp } from "./app.js";

const log = createJsonLog();

async function main(): Promise<void> {
  const { registry } = loadConfig();
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (databaseUrl === "") throw new ConfigError("DATABASE_URL is empty or missing");
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port <= 0)
    throw new ConfigError("PORT must be a positive whole number");

  const store = createPostgresStore(databaseUrl);
  const results = await recordWorkspaces({
    registry,
    ports: createLinearPorts(registry),
    store,
    log,
  });
  log.info("web.workspaces", {
    recorded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    testMode: registry.isTestMode(),
  });

  const server = serve({ fetch: createApp({ registry, store, log }).fetch, port });
  log.info("web.started", { port });

  const stop = (signal: string) => {
    log.info("web.stopping", { signal });
    server.close(() => {
      void store.close().finally(() => process.exit(0));
    });
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));
}

main().catch((err: unknown) => {
  log.error("web.failed", {
    errorClass: err instanceof Error ? err.name : "unknown",
    message: err instanceof ConfigError ? err.message : null,
  });
  process.exit(1);
});
