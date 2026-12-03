/** Runs the SQL files in `db/migrations/` against Postgres, once each, in name order. */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "postgres";
import {
  type AppliedMigration,
  checksum,
  type MigrationFile,
  planMigrations,
} from "../domain/migrations.js";

/** Same number for every router process, so two deploys never migrate at the same time. */
const MIGRATION_LOCK_ID = 7_240_197_004;

/** Reads every `.sql` file in the folder, sorted by name. */
export function loadMigrationFiles(dir = "db/migrations"): MigrationFile[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));
}

/**
 * Runs pending migrations in one transaction under an advisory lock. Returns the names it ran.
 * Throws ConfigError (before any change) when an applied file was edited or is missing.
 */
export async function runMigrations(sql: Sql, files: readonly MigrationFile[]): Promise<string[]> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK_ID})`;
    await tx`
      create table if not exists schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `;
    const applied = await tx<
      AppliedMigration[]
    >`select name, checksum from schema_migrations order by name`;
    const pending = planMigrations(files, applied);
    for (const file of pending) {
      await tx.unsafe(file.sql);
      await tx`insert into schema_migrations (name, checksum) values (${file.name}, ${checksum(file.sql)})`;
    }
    return pending.map((f) => f.name);
  });
}
