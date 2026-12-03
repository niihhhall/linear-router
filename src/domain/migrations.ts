/**
 * Rules for SQL migrations in `db/migrations/`. Pure: the migrator does the database work.
 *
 * Files run once, in name order. An applied file must never change; add a new file instead.
 */

import { createHash } from "node:crypto";
import { ConfigError } from "./errors.js";

export interface MigrationFile {
  name: string;
  sql: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
}

const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

/** SHA-256 of the file text with line ends made the same on every OS. */
export function checksum(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

/** Returns the files still to run, in order. Throws ConfigError when history and files disagree. */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationFile[] {
  for (const f of files) {
    if (!NAME.test(f.name)) {
      throw new ConfigError(`migration ${f.name} must be named like 0001_short_name.sql`);
    }
  }
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const byName = new Map(sorted.map((f) => [f.name, f]));

  for (const done of applied) {
    const f = byName.get(done.name);
    if (!f) throw new ConfigError(`migration ${done.name} ran but is missing from db/migrations`);
    if (checksum(f.sql) !== done.checksum) {
      throw new ConfigError(
        `migration ${done.name} was changed after it ran; restore it and add a new migration instead`,
      );
    }
  }

  const appliedNames = new Set(applied.map((a) => a.name));
  const newest = [...appliedNames].sort().at(-1);
  const pending = sorted.filter((f) => !appliedNames.has(f.name));
  for (const f of pending) {
    if (newest !== undefined && f.name < newest) {
      throw new ConfigError(
        `migration ${f.name} is older than the applied ${newest}; rename it to sort last`,
      );
    }
  }
  return pending;
}
