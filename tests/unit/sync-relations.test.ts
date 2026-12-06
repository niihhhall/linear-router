import { beforeEach, describe, expect, it } from "vitest";
import { type SyncDeps, syncIssueOut } from "../../src/actions/sync-issue.js";
import type { IssueRelation } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { type FakeLinear, fakeLinear } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};

const hubIssue = (id: string, labelNames: string[] = []): HubIssue => ({
  id,
  identifier: `MRK-${id}`,
  title: `Issue ${id}`,
  description: null,
  priority: 0,
  estimate: null,
  dueDate: null,
  state: { name: "Todo", type: "unstarted" },
  labelNames,
  assigneeEmail: null,
  parentId: null,
  projectId: "hub-p1",
  updatedAt: "2026-12-06T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
});

const context = (): ClientContext => ({
  states: [
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-cancel", name: "Canceled", type: "canceled", position: 5 },
  ],
  labels: [{ id: "l-internal", name: "internal" }],
  usesEstimates: false,
  members: [],
});

describe("issue relations Markeye to client", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let clientRelations: IssueRelation[];

  beforeEach(async () => {
    store = createMemoryStore();
    clientRelations = [];
    linear = fakeLinear({
      markeye: {
        projects: [],
        issues: {},
        teams: [],
        fullIssues: { h1: hubIssue("h1"), h2: hubIssue("h2"), h3: hubIssue("h3", ["internal"]) },
        relations: [
          { type: "blocks", issueId: "h1", relatedIssueId: "h2" },
          { type: "blocks", issueId: "h1", relatedIssueId: "h3" },
          { type: "related", issueId: "h2", relatedIssueId: "h1" },
          { type: "similar", issueId: "h1", relatedIssueId: "h2" },
        ],
      },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        contexts: { "t-acme": context() },
        relations: clientRelations,
      },
    });
    const registry = testRegistry();
    for (const w of registry.list()) {
      await store.upsertWorkspace({
        slug: w.slug,
        role: w.role,
        linearOrgId: `o-${w.slug}`,
        routerUserId: `a-${w.slug}`,
        test: w.test,
      });
    }
    const created = await store.createLink({
      hubProjectId: "hub-p1",
      clientSlug: "acme",
      clientTeamId: "t-acme",
      clientProjectId: "client-p1",
    });
    link = await store.updateLink(created.id, { status: "active", confirmedBy: "operator" });
    deps = {
      registry,
      ports: linear,
      store,
      guardrails: GUARDRAILS,
      log: recordingLog(),
      now: () => new Date("2026-12-06T12:00:00.000Z"),
    };
  });

  const run = (id: string) => syncIssueOut({ linkId: link.id, hubIssueId: id }, deps);
  const copyOf = async (id: string) =>
    (await store.findMappingByHubId(link.id, "issue", id))?.clientId ?? "";

  it("adds relations once both issues are copied, in any order, and only once", async () => {
    await run("h1");
    expect(linear.writes.filter((w) => w.kind === "createIssueRelation")).toEqual([]);
    await run("h2");
    const c1 = await copyOf("h1");
    const c2 = await copyOf("h2");
    expect(clientRelations).toEqual([
      { type: "blocks", issueId: c1, relatedIssueId: c2 },
      { type: "related", issueId: c2, relatedIssueId: c1 },
    ]);
    const before = linear.writes.length;
    expect(await run("h1")).toMatchObject({ outcome: "unchanged", writes: 0 });
    expect(await run("h2")).toMatchObject({ outcome: "unchanged", writes: 0 });
    expect(linear.writes.length).toBe(before);
  });

  it("never relates to an internal issue, and logs each relation write", async () => {
    await run("h3");
    await run("h1");
    await run("h2");
    expect(await store.findMappingByHubId(link.id, "issue", "h3")).toBeNull();
    expect(clientRelations).toHaveLength(2);
    const rows = await store.listLog({ linkId: link.id });
    expect(rows.filter((r) => r.step === "write.relation.create")).toHaveLength(2);
  });
});
