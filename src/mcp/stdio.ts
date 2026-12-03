/**
 * Local MCP over stdio (T13). Run: `pnpm mcp` (reads `.env`). Kiro starts it; see `docs/mcp.md`.
 *
 * Pass-through tools work with the app credentials in `.env`. Link tools and the follow up sync
 * need the router database, which takes no connections from outside Render; the local MCP then
 * says so, and the hosted MCP on `router-web` (`/mcp`) does those.
 *
 * Logs go to stderr, because stdout carries the MCP messages.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "../services/config.js";
import { createJsonLog } from "../services/json-log.js";
import { createLinearPorts } from "../services/linear.js";
import { createPostgresStore } from "../services/postgres-store.js";
import { createMcpServer } from "./server.js";

const log = createJsonLog((line) => process.stderr.write(`${line}\n`));

async function main(): Promise<void> {
  const { registry, guardrails } = loadConfig();
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  let store = null;
  if (databaseUrl !== "") {
    const candidate = createPostgresStore(databaseUrl, { max: 1 });
    try {
      await candidate.ping();
      store = candidate;
    } catch {
      log.warn("mcp.no_database", { reason: "database not reachable from here" });
      await candidate.close().catch(() => undefined);
    }
  }
  const server = createMcpServer({
    registry,
    ports: createLinearPorts(registry),
    store,
    guardrails,
    log,
  });
  await server.connect(new StdioServerTransport());
  log.info("mcp.started", {
    transport: "stdio",
    database: store !== null,
    testMode: registry.isTestMode(),
  });
}

main().catch((err: unknown) => {
  log.error("mcp.failed", { errorClass: err instanceof Error ? err.name : "unknown" });
  process.exit(1);
});
