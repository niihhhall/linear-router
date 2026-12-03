import { describe, expect, it } from "vitest";
import { MappingError } from "../../src/domain/errors.js";
import {
  type ClientContext,
  cancelStateId,
  type HubIssue,
  mapIssue,
} from "../../src/domain/mapping.js";

const hub = (over: Partial<HubIssue> = {}): HubIssue => ({
  id: "hub-i1",
  identifier: "MRK-1",
  title: "Fix the login page",
  description: "Steps:\n1. Open\n2. Click",
  priority: 2,
  estimate: 3,
  dueDate: "2026-12-20",
  state: { name: "In Progress", type: "started" },
  labelNames: ["Bug", "internal", "client:acme", "Frontend"],
  assigneeEmail: "dev@acme.test",
  parentId: null,
  projectId: "hub-p1",
  updatedAt: "2026-12-03T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
  ...over,
});

const ctx = (over: Partial<ClientContext> = {}): ClientContext => ({
  states: [
    { id: "s-backlog", name: "Backlog", type: "backlog", position: 0 },
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-doing", name: "Doing", type: "started", position: 2 },
    { id: "s-review", name: "In Review", type: "started", position: 3 },
    { id: "s-done", name: "Done", type: "completed", position: 4 },
    { id: "s-cancel", name: "Canceled", type: "canceled", position: 5 },
    { id: "s-dupe", name: "Duplicate", type: "canceled", position: 6 },
  ],
  labels: [
    { id: "l-bug", name: "bug" },
    { id: "l-other", name: "Other" },
  ],
  usesEstimates: true,
  members: [{ id: "u-dev", email: "Dev@Acme.test" }],
  ...over,
});

const OPTS = { internalLabel: "internal", parentClientId: null };

describe("mapIssue (R8)", () => {
  it("copies title, description, priority, estimate and due date as they are", () => {
    const { write } = mapIssue(hub(), ctx(), OPTS);
    expect(write).toMatchObject({
      title: "Fix the login page",
      description: "Steps:\n1. Open\n2. Click",
      priority: 2,
      estimate: 3,
      dueDate: "2026-12-20",
    });
  });

  it("does not rewrite the operator's text, dashes included", () => {
    const text = "Phase 1 \u2014 setup";
    expect(mapIssue(hub({ title: text, description: text }), ctx(), OPTS).write).toMatchObject({
      title: text,
      description: text,
    });
  });

  it("maps the state by the same name and type first", () => {
    const sameName = ctx({
      states: [
        ...ctx().states,
        { id: "s-inprog", name: "in progress", type: "started", position: 9 },
      ],
    });
    expect(mapIssue(hub(), sameName, OPTS).write.stateId).toBe("s-inprog");
  });

  it("else maps to the first state of the same type", () => {
    expect(mapIssue(hub(), ctx(), OPTS).write.stateId).toBe("s-doing");
    expect(
      mapIssue(hub({ state: { name: "Shipped", type: "completed" } }), ctx(), OPTS).write.stateId,
    ).toBe("s-done");
  });

  it("does not use a same name state of another type", () => {
    const tricky = ctx({
      states: [...ctx().states, { id: "s-odd", name: "In Progress", type: "backlog", position: 9 }],
    });
    expect(mapIssue(hub(), tricky, OPTS).write.stateId).toBe("s-doing");
  });

  it("gives MappingError when the client team has no state of that type", () => {
    const noTriage = ctx();
    expect(() =>
      mapIssue(hub({ state: { name: "Triage", type: "triage" } }), noTriage, OPTS),
    ).toThrow(MappingError);
  });

  it("maps labels by name, never copies internal or client labels, and lists the missing ones", () => {
    const mapped = mapIssue(hub(), ctx(), OPTS);
    expect(mapped.write.labelIds).toEqual(["l-bug"]);
    expect(mapped.missingLabels).toEqual(["Frontend"]);
  });

  it("lists a missing label once", () => {
    expect(mapIssue(hub({ labelNames: ["New", "new", "NEW"] }), ctx(), OPTS).missingLabels).toEqual(
      ["New"],
    );
  });

  it("assigns by email only when that person is a member of the client workspace", () => {
    expect(mapIssue(hub(), ctx(), OPTS).write.assigneeId).toBe("u-dev");
    expect(
      mapIssue(hub({ assigneeEmail: "nihal@markeye.test" }), ctx(), OPTS).write.assigneeId,
    ).toBeNull();
    expect(mapIssue(hub({ assigneeEmail: null }), ctx(), OPTS).write.assigneeId).toBeNull();
  });

  it("leaves the estimate out when the client team does not use estimates", () => {
    const { write } = mapIssue(hub(), ctx({ usesEstimates: false }), OPTS);
    expect("estimate" in write).toBe(false);
  });

  it("sets the parent only when the parent is mirrored", () => {
    expect(mapIssue(hub({ parentId: "hub-parent" }), ctx(), OPTS).write.parentId).toBeNull();
    expect(
      mapIssue(hub({ parentId: "hub-parent" }), ctx(), { ...OPTS, parentClientId: "client-parent" })
        .write.parentId,
    ).toBe("client-parent");
  });

  it("gives the same hash for the same result and a new hash for any change", () => {
    const a = mapIssue(hub(), ctx(), OPTS).hash;
    expect(mapIssue(hub({ updatedAt: "2026-12-04T00:00:00.000Z" }), ctx(), OPTS).hash).toBe(a);
    expect(
      mapIssue(hub({ labelNames: ["Frontend", "Bug", "client:acme", "internal"] }), ctx(), OPTS)
        .hash,
    ).toBe(a);
    for (const change of [
      { title: "Other" },
      { description: null },
      { priority: 1 },
      { dueDate: null },
      { state: { name: "Todo", type: "unstarted" } },
      { labelNames: ["Bug"] },
      { assigneeEmail: null },
    ] as Partial<HubIssue>[]) {
      expect(mapIssue(hub(change), ctx(), OPTS).hash).not.toBe(a);
    }
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("cancelStateId (R10, R11)", () => {
  it("picks the first canceled state", () => {
    expect(cancelStateId(ctx())).toBe("s-cancel");
  });

  it("gives MappingError when the team has no canceled state", () => {
    expect(() =>
      cancelStateId(ctx({ states: ctx().states.filter((s) => s.type !== "canceled") })),
    ).toThrow(MappingError);
  });
});
