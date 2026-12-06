import { beforeEach, describe, expect, it } from "vitest";
import { resetUrlKeys } from "../../src/actions/link-text.js";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import { syncProject } from "../../src/actions/sync-project.js";
import type { ProjectDetails, ProjectStatus } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { GuardrailError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { HubIssue } from "../../src/domain/mapping.js";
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
const T0 = "2026-12-03T10:00:00.000Z";
const T1 = "2026-12-03T11:00:00.000Z";
const T2 = "2026-12-03T12:00:00.000Z";

const statuses = (prefix: string): ProjectStatus[] => [
  { id: `${prefix}-backlog`, name: "Backlog", type: "backlog", position: 1 },
  { id: `${prefix}-planned`, name: "Planned", type: "planned", position: 2 },
  {
    id: `${prefix}-started`,
    name: prefix === "h" ? "In Progress" : "Active",
    type: "started",
    position: 3,
  },
];

const details = (id: string, over: Partial<ProjectDetails> = {}): ProjectDetails => ({
  id,
  name: "Router Test",
  labelNames: [],
  description: "Summary",
  content: "Body",
  status: { id: "x", name: "Backlog", type: "backlog" },
  updatedAt: T0,
  milestones: [],
  ...over,
});

describe("project details and milestones both ways (T12, R15)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubD: Record<string, ProjectDetails>;
  let clientD: Record<string, ProjectDetails>;
  let clientIssuesForLinks: Record<string, HubIssue>;

  async function setup(env: Record<string, string> = {}, hubName = "Router Test") {
    store = createMemoryStore();
    hubD = {
      "hub-p1": details("hub-p1", {
        name: hubName,
        status: { id: "h-backlog", name: "Backlog", type: "backlog" },
      }),
    };
    clientD = {
      "client-p1": details("client-p1", {
        status: { id: "c-backlog", name: "Backlog", type: "backlog" },
      }),
    };
    resetUrlKeys();
    clientIssuesForLinks = {};
    const issueAt = (id: string, identifier: string): HubIssue => ({
      id,
      identifier,
      title: identifier,
      description: null,
      priority: 0,
      estimate: null,
      dueDate: null,
      state: { name: "Todo", type: "unstarted" },
      labelNames: [],
      assigneeEmail: null,
      parentId: null,
      projectId: null,
      updatedAt: T0,
      archivedAt: null,
      trashed: false,
    });
    linear = fakeLinear({
      markeye: {
        projects: [],
        issues: {},
        teams: [],
        details: hubD,
        statuses: statuses("h"),
        fullIssues: { "hub-i4": issueAt("hub-i4", "ESP-4"), "hub-i9": issueAt("hub-i9", "ESP-9") },
      },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        details: clientD,
        statuses: statuses("c"),
        fullIssues: Object.assign(clientIssuesForLinks, {
          "client-i4": issueAt("client-i4", "CLI-14"),
        }),
      },
    });
    const registry = testRegistry(env);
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
      now: () => new Date(T2),
    };
    // A first pass from the hub sets the baseline (both sides are equal here).
    await syncProject({ linkId: link.id, source: "hub" }, deps);
    linear.writes.length = 0;
  }
  const run = (source: "hub" | "client") => syncProject({ linkId: link.id, source }, deps);
  const hubP = () => hubD["hub-p1"] as ProjectDetails;
  const clientP = () => clientD["client-p1"] as ProjectDetails;

  beforeEach(async () => {
    await setup();
  });

  it("copies a hub status and summary change to the client, status by type", async () => {
    Object.assign(hubP(), {
      description: "New summary",
      status: { id: "h-started", name: "In Progress", type: "started" },
      updatedAt: T1,
    });
    expect(await run("hub")).toMatchObject({ outcome: "updated", writes: 1 });
    expect(linear.writes).toEqual([
      {
        slug: "acme",
        kind: "updateProject",
        id: "client-p1",
        input: { description: "New summary", statusId: "c-started" },
      },
    ]);
    linear.writes.length = 0;
    expect(await run("hub")).toMatchObject({ outcome: "unchanged", writes: 0 });
  });

  it("points issue links in the body at the client copies, and stays stable", async () => {
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-i4",
      clientId: "client-i4",
      lastHash: "h",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    Object.assign(hubP(), {
      content:
        "M1: [ESP-4](https://linear.app/markeye/issue/ESP-4/setup), [ESP-9](https://linear.app/markeye/issue/ESP-9)",
      updatedAt: T1,
    });
    await run("hub");
    const w = linear.writes.find((x) => x.kind === "updateProject");
    expect(w?.kind === "updateProject" && w.input.content).toBe(
      "M1: [CLI-14](https://linear.app/acme/issue/CLI-14/cli-14), `ESP-9`",
    );
    linear.writes.length = 0;
    expect(await run("hub")).toMatchObject({ outcome: "unchanged" });
    // ESP-9 gets its copy later: the next run refreshes the link with no hub edit.
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-i9",
      clientId: "client-i4b",
      lastHash: "h",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    clientIssuesForLinks["client-i4b"] = {
      ...(clientIssuesForLinks["client-i4"] as HubIssue),
      id: "client-i4b",
      identifier: "CLI-19",
    };
    await run("hub");
    const refresh = linear.writes.find((x) => x.kind === "updateProject");
    expect(refresh?.kind === "updateProject" && refresh.input).toEqual({
      content:
        "M1: [CLI-14](https://linear.app/acme/issue/CLI-14/cli-14), [CLI-19](https://linear.app/acme/issue/CLI-19/cli-14)",
    });
    linear.writes.length = 0;
    expect(await run("hub")).toMatchObject({ outcome: "unchanged" });
  });

  it("copies a client body change to the hub", async () => {
    Object.assign(clientP(), { content: "Client body", updatedAt: T1 });
    await run("client");
    expect(linear.writes).toEqual([
      { slug: "markeye", kind: "updateProject", id: "hub-p1", input: { content: "Client body" } },
    ]);
  });

  it("lets the newer side win the same field and logs the conflict", async () => {
    Object.assign(hubP(), { description: "Hub", updatedAt: T1 });
    Object.assign(clientP(), { description: "Client", updatedAt: T2 });
    await run("client");
    expect(linear.writes.map((w) => w.slug)).toEqual(["markeye"]);
    const rows = await store.listLog({ linkId: link.id });
    expect(rows.find((r) => r.result === "conflict")?.conflict).toMatchObject({
      fields: ["description"],
      winner: "client",
    });
  });

  it("creates milestones on the other side and updates them both ways", async () => {
    hubP().milestones.push({
      id: "hm1",
      name: "Beta",
      description: null,
      targetDate: "2026-12-20",
      updatedAt: T1,
    });
    clientP().milestones.push({
      id: "cm1",
      name: "Client ask",
      description: "x",
      targetDate: null,
      updatedAt: T1,
    });
    await run("hub");
    expect(linear.writes.map((w) => [w.slug, w.kind])).toEqual([
      ["acme", "createMilestone"],
      ["markeye", "createMilestone"],
    ]);
    linear.writes.length = 0;
    expect(await run("hub")).toMatchObject({ outcome: "unchanged" });
    const copy = clientP().milestones.find((m) => m.name === "Beta");
    if (copy) Object.assign(copy, { targetDate: "2026-12-24", updatedAt: T2 });
    await run("client");
    expect(linear.writes).toEqual([
      { slug: "markeye", kind: "updateMilestone", id: "hm1", input: { targetDate: "2026-12-24" } },
    ]);
  });

  it("marks the copy [Removed] when a milestone goes away or turns internal, once", async () => {
    hubP().milestones.push({
      id: "hm1",
      name: "Beta",
      description: null,
      targetDate: null,
      updatedAt: T1,
    });
    hubP().milestones.push({
      id: "hm2",
      name: "Gamma",
      description: null,
      targetDate: null,
      updatedAt: T1,
    });
    await run("hub");
    linear.writes.length = 0;
    hubP().milestones.splice(0, 1);
    const gamma = hubP().milestones[0];
    if (gamma) gamma.name = "[internal] Gamma";
    await run("hub");
    expect(
      linear.writes.map((w) => (w.kind === "updateMilestone" ? w.input.name : w.kind)).sort(),
    ).toEqual(["[Removed] Beta", "[Removed] Gamma"]);
    linear.writes.length = 0;
    await run("hub");
    expect(linear.writes).toEqual([]);
  });

  it("never copies a hub milestone that starts with [internal]", async () => {
    hubP().milestones.push({
      id: "hm1",
      name: "[internal] Budget",
      description: null,
      targetDate: null,
      updatedAt: T1,
    });
    await run("hub");
    expect(linear.writes).toEqual([]);
  });

  it("never syncs a hub project with the internal label", async () => {
    Object.assign(hubP(), { labelNames: ["internal"], description: "Secret", updatedAt: T1 });
    expect(await run("hub")).toMatchObject({ outcome: "skipped_internal" });
    expect(linear.writes).toEqual([]);
  });

  it("blocks hub writes in test mode outside Router Test, before any write", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, "Especia Build Updates");
    Object.assign(clientP(), { content: "Client body", updatedAt: T1 });
    await expect(run("client")).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
  });
});
