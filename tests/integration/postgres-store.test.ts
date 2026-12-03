/**
 * Runs the StorePort contract against real Postgres. Needs `TEST_DATABASE_URL` (CI sets it with a
 * Postgres service container). Skipped when it is not set. The database is wiped, so never point
 * this at a real router database.
 */

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StorePort } from "../../src/adapters/store-port.js";
import { ConfigError } from "../../src/domain/errors.js";
import { loadMigrationFiles, runMigrations } from "../../src/services/migrator.js";
import { createPostgresStore } from "../../src/services/postgres-store.js";
import { storeContract } from "../support/store-contract.js";

const url = process.env.TEST_DATABASE_URL;

if (!url) {
  describe.skip("postgres (set TEST_DATABASE_URL to run)", () => {
    it("skipped", () => {});
  });
} else {
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  let store: StorePort;

  beforeAll(async () => {
    await admin.unsafe("drop schema public cascade; create schema public;");
    await runMigrations(admin, loadMigrationFiles());
    store = createPostgresStore(url);
  });

  afterAll(async () => {
    await store?.close();
    await admin.end();
  });

  storeContract("postgres", async () => {
    await admin.unsafe(
      "truncate sync_log, entity_map, links, jobs, workspaces restart identity cascade",
    );
    return store;
  });

  describe("migrations on postgres", () => {
    it("is a no-op the second time", async () => {
      expect(await runMigrations(admin, loadMigrationFiles())).toEqual([]);
    });

    it("stops when an applied migration was edited", async () => {
      const files = loadMigrationFiles().map((f, i) =>
        i === 0 ? { ...f, sql: `${f.sql}\n-- edited` } : f,
      );
      await expect(runMigrations(admin, files)).rejects.toBeInstanceOf(ConfigError);
    });
  });
}
