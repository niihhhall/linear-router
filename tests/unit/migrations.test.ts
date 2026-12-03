import { describe, expect, it } from "vitest";
import { ConfigError } from "../../src/domain/errors.js";
import { checksum, planMigrations } from "../../src/domain/migrations.js";
import { loadMigrationFiles } from "../../src/services/migrator.js";

const file = (name: string, sql = `select 1; -- ${name}`) => ({ name, sql });
const applied = (f: { name: string; sql: string }) => ({ name: f.name, checksum: checksum(f.sql) });

describe("planMigrations", () => {
  const a = file("0001_init.sql");
  const b = file("0002_more.sql");
  const c = file("0003_last.sql");

  it("runs every file in name order on an empty database", () => {
    expect(planMigrations([c, a, b], []).map((f) => f.name)).toEqual([
      "0001_init.sql",
      "0002_more.sql",
      "0003_last.sql",
    ]);
  });

  it("runs only files that have not run", () => {
    expect(planMigrations([a, b, c], [applied(a)]).map((f) => f.name)).toEqual([
      "0002_more.sql",
      "0003_last.sql",
    ]);
    expect(planMigrations([a, b], [applied(a), applied(b)])).toEqual([]);
  });

  it("stops when an applied file was edited", () => {
    expect(() => planMigrations([{ ...a, sql: `${a.sql} -- edited` }], [applied(a)])).toThrow(
      ConfigError,
    );
    expect(() => planMigrations([{ ...a, sql: `${a.sql} -- edited` }], [applied(a)])).toThrow(
      /0001_init\.sql was changed after it ran/,
    );
  });

  it("stops when an applied file is missing", () => {
    expect(() => planMigrations([b], [applied(a)])).toThrow(/0001_init\.sql ran but is missing/);
  });

  it("stops when a new file sorts before an applied one", () => {
    expect(() => planMigrations([a, b, c], [applied(a), applied(c)])).toThrow(
      /0002_more\.sql is older/,
    );
  });

  it("rejects a badly named file", () => {
    expect(() => planMigrations([file("init.sql")], [])).toThrow(/init\.sql/);
    expect(() => planMigrations([file("0001_Init.sql")], [])).toThrow(ConfigError);
  });

  it("treats Windows and Unix line ends as the same file", () => {
    expect(checksum("a\r\nb\r\n")).toBe(checksum("a\nb\n"));
  });
});

describe("committed migrations", () => {
  it("are well named, in order and plan cleanly", () => {
    const files = loadMigrationFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(files[0]?.name).toBe("0001_init.sql");
    expect(planMigrations(files, []).length).toBe(files.length);
  });

  it("create the tables the router needs", () => {
    const sql = loadMigrationFiles()
      .map((f) => f.sql)
      .join("\n");
    for (const table of ["workspaces", "links", "entity_map", "jobs", "sync_log"]) {
      expect(sql).toMatch(new RegExp(`create table ${table} \\(`));
    }
  });
});
