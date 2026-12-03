import { describe, expect, it } from "vitest";
import { resolveFields } from "../../src/domain/conflict.js";
import { MappingError } from "../../src/domain/errors.js";

const OLD = "2026-12-03T10:00:00.000Z";
const NEW = "2026-12-03T11:00:00.000Z";

describe("resolveFields (conflict rule, R14)", () => {
  it("sends a field changed on one side only to the other side, with no conflict", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "Hub title" } },
      { updatedAt: NEW, changed: { priority: 2 } },
    );
    expect(r.writes).toEqual({ hub: ["priority"], client: ["title"] });
    expect(r.decisions).toEqual([
      { field: "priority", winner: "client", conflict: false },
      { field: "title", winner: "hub", conflict: false },
    ]);
    expect(r.conflict).toBeNull();
  });

  it("lets the newer client win a field both sides changed, and records the conflict", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "Hub" } },
      { updatedAt: NEW, changed: { title: "Client" } },
    );
    expect(r.writes).toEqual({ hub: ["title"], client: [] });
    expect(r.conflict).toEqual({
      fields: ["title"],
      hubUpdatedAt: OLD,
      clientUpdatedAt: NEW,
      winner: "client",
    });
  });

  it("lets the newer hub win", () => {
    const r = resolveFields(
      { updatedAt: NEW, changed: { title: "Hub" } },
      { updatedAt: OLD, changed: { title: "Client" } },
    );
    expect(r.writes).toEqual({ hub: [], client: ["title"] });
    expect(r.conflict?.winner).toBe("hub");
  });

  it("lets the hub win on equal timestamps, still as a conflict", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "Hub" } },
      { updatedAt: OLD, changed: { title: "Client" } },
    );
    expect(r.writes.client).toEqual(["title"]);
    expect(r.conflict?.winner).toBe("hub");
  });

  it("writes nothing when both sides changed a field to the same value", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "Same", labels: ["a", "b"] } },
      { updatedAt: NEW, changed: { title: "Same", labels: ["a", "b"] } },
    );
    expect(r.decisions).toEqual([]);
    expect(r.writes).toEqual({ hub: [], client: [] });
    expect(r.conflict).toBeNull();
  });

  it("lists only the conflicting fields in the note, sorted", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "H", state: "s1", dueDate: "2026-12-10" } },
      { updatedAt: NEW, changed: { title: "C", state: "s2", priority: 1 } },
    );
    expect(r.conflict?.fields).toEqual(["state", "title"]);
    expect(r.writes).toEqual({ hub: ["priority", "state", "title"], client: ["dueDate"] });
  });

  it("rejects a bad updatedAt with a MappingError", () => {
    expect(() =>
      resolveFields({ updatedAt: "not a date", changed: {} }, { updatedAt: NEW, changed: {} }),
    ).toThrow(MappingError);
  });

  it("keeps field values out of the conflict note", () => {
    const r = resolveFields(
      { updatedAt: OLD, changed: { title: "secret hub text" } },
      { updatedAt: NEW, changed: { title: "secret client text" } },
    );
    expect(JSON.stringify(r.conflict)).not.toContain("secret");
  });
});
