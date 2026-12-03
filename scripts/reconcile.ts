/**
 * One catch-up run now (T16): `pnpm reconcile`. The worker runs it every 15 minutes by itself.
 * Needs the router database, so run it as a Render one-off job on `router-worker`.
 * Prints counts only.
 */

import { reconcileLinks } from "../src/actions/reconcile.js";
import { ConfigError, RouterError } from "../src/domain/errors.js";
import { loadConfig } from "../src/services/config.js";
import { createJsonLog } from "../src/services/json-log.js";
import { createLinearPorts } from "../src/services/linear.js";
import { createPostgresStore } from "../src/services/postgres-store.js";

async function main(): Promise<void> {
  const { registry, guardrails } = loadConfig();
  const url = (process.env.DATABASE_URL ?? "").trim();
  if (url === "") throw new ConfigError("DATABASE_URL is empty or missing");
  const store = createPostgresStore(url, { max: 1 });
  try {
    const r = await reconcileLinks({
      registry,
      ports: createLinearPorts(registry),
      store,
      guardrails,
      log: createJsonLog((line) => process.stderr.write(`${line}\n`)),
    });
    console.log(
      `Catch-up: ${r.links} active link(s), ${r.queued} job(s) queued, ${r.failedLinks} link(s) failed.`,
    );
  } finally {
    await store.close();
  }
}

main().catch((err: unknown) => {
  console.error(
    err instanceof RouterError
      ? `${err.code}: ${err.message}\nFix: ${err.fixLine}`
      : "Error: catch-up failed",
  );
  process.exit(1);
});
