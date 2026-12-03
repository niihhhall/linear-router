/**
 * Runs pending SQL migrations against `DATABASE_URL`. Run: `pnpm db:migrate`.
 *
 * Prints migration names only, never the connection string.
 */

import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { ConfigError } from "../src/domain/errors.js";
import { loadMigrationFiles, runMigrations } from "../src/services/migrator.js";

async function main(): Promise<void> {
  const url = (process.env.DATABASE_URL ?? "").trim();
  if (url === "") throw new ConfigError("DATABASE_URL is empty or missing");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const ran = await runMigrations(sql, loadMigrationFiles());
    console.log(ran.length === 0 ? "migrate: up to date" : `migrate: ran ${ran.join(", ")}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    const name = err instanceof Error ? err.name : "Error";
    const message = err instanceof Error ? err.message : String(err);
    console.error(`migrate failed: ${name}: ${message}`);
    process.exit(1);
  });
}
