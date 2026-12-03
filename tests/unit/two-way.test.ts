import { describe, expect, it } from "vitest";
import type { HubIssue } from "../../src/domain/mapping.js";
import {
  changedFields,
  type IssueSnapshot,
  issueFields,
  parseSnapshot,
  planIssueSync,
} from "../../src/domain/two-way.js";

const issue = (over: Partial<HubIssue> = {}): HubIssue => ({
  id: "i1",
  identifier: "MRK-1",
  title: "Fix login",
  description: "Steps",
  priority: 2,
  estimate: null,
  dueDate: null,
  state: { name: "Todo", type: "unstarted" },
  labelNames: [],
  assigneeEmail: null,
  parentId: null,
  projectId: "p1",
  updatedAt: "2026-12-03T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
  ...over,
});

const snap = (hub: HubIssue, client: HubIssue): IssueSnapshot => ({
  hub: issueFields(hub),
  client: issueFields(client),
});

describe("two way issue fields (T11)", () => {
  it("finds the fields one side changed since its snapshot, states by name and type", () => {
    const before = issueFields(issue());
    expect(changedFields(issueFields(issue()), before)).toEqual({});
    expect(
      changedFields(
        issueFields(issue({ title: "New", state: { name: "done", type: "completed" } })),
        before,
      ),
    ).toEqual({ title: "New", state: { name: "done", type: "completed" } });
    expect(
      changedFields(issueFields(issue({ state: { name: "TODO", type: "unstarted" } })), before),
    ).toEqual({});
  });

  it("sends a client change to the hub", () => {
    const hub = issue();
    const client = issue({ id: "c1", state: { name: "Backlog", type: "backlog" } });
    const plan = planIssueSync(
      hub,
      { ...client, title: "Client title", updatedAt: "2026-12-03T11:00:00.000Z" },
      snap(hub, client),
      "client",
    );
    expect(plan.writes).toEqual({ hub: ["title"], client: [] });
    expect(plan.conflict).toBeNull();
  });

  it("keeps a client state that only differs by team naming as unchanged", () => {
    const hub = issue({ state: { name: "In Progress", type: "started" } });
    const client = issue({ id: "c1", state: { name: "Doing", type: "started" } });
    const plan = planIssueSync(hub, client, snap(hub, client), "client");
    expect(plan.decisions).toEqual([]);
  });

  it("lets the newer side win a field both changed, and reports it", () => {
    const hub = issue();
    const client = issue({ id: "c1" });
    const plan = planIssueSync(
      { ...hub, title: "Hub", updatedAt: "2026-12-03T12:00:00.000Z" },
      { ...client, title: "Client", priority: 1, updatedAt: "2026-12-03T11:00:00.000Z" },
      snap(hub, client),
      "client",
    );
    expect(plan.writes).toEqual({ hub: ["priority"], client: ["title"] });
    expect(plan.conflict).toMatchObject({ fields: ["title"], winner: "hub" });
  });

  it("with no snapshot counts every field as changed by the sending side only", () => {
    const plan = planIssueSync(issue(), issue({ id: "c1", title: "Client" }), null, "client");
    expect(plan.writes.client).toEqual([]);
    expect(plan.writes.hub).toEqual([
      "description",
      "dueDate",
      "estimate",
      "priority",
      "state",
      "title",
    ]);
    expect(planIssueSync(issue(), issue({ id: "c1" }), null, "hub").writes.hub).toEqual([]);
  });

  it("reads a stored snapshot and refuses one that does not fit", () => {
    const s = snap(issue(), issue());
    expect(parseSnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot({ hub: { title: 1 } })).toBeNull();
  });
});
