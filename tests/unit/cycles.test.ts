import { beforeEach, describe, expect, it } from "vitest";
import { type SyncDeps, syncIssueOut } from "../../src/actions/sync-issue.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { matchCycle } from "../../src/domain/cycles.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue, IssueCycle } from "../../src/domain/mapping.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { type FakeLinear, fakeLinear } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const cycle = (id: string, start: string, end: string, name: string | null = null): IssueCycle => ({
  id,
  name,
  number: 1,
  startsAt: `${start}T00:00:00.000Z`,
  endsAt: `${end}T00:00:00.000Z`,
});

describe("matchCycle (T23)", () => {
  const hub = cycle("h1", "2026-12-01", "2026-12-15", "Sprint 4");

  it("prefers the same days and name, then the same days, then the cycle holding the start", () => {
    const sameDaysOther = cycle("c2", "2026-12-01", "2026-12-15", "Other");
    const sameDaysName = cycle("c1", "2026-12-01", "2026-12-15", "sprint 4");
    expect(matchCycle(hub, [sameDaysOther, sameDaysName])?.id).toBe("c1");
    expect(matchCycle(hub, [sameDaysOther])?.id).toBe("c2");
    expect(matchCycle(hub, [cycle("c3", "2026-11-25", "2026-12-09")])?.id).toBe("c3");
    expect(matchCycle(hub, [cycle("c4", "2026-12-20", "2026-12-30")])).toBeNull();
  });
});

describe("issue copy in the client cycle (T23, R27)", () => {
  const GUARDRAILS: Guardrails = {
    maxWritesPerJob: 50,
    maxWritesPerHourPerWorkspace: 500,
    testMaxIssuesPerRun: 5,
    internalLabel: "internal",
    internalCommentPrefix: "[internal]",
  };
  const ctx = (): ClientContext => ({
    states: [{ id: "s-todo", name: "Todo", type: "unstarted", position: 1 }],
    labels: [],
    usesEstimates: false,
    members: [],
  });
  const hubIssue = (over: Partial<HubIssue>): HubIssue => ({
    id: "hub-i1",
    identifier: "MRK-1",
    title: "Fix login",
    description: null,
    priority: 0,
    estimate: null,
    dueDate: null,
    state: { name: "Todo", type: "unstarted" },
    labelNames: [],
    assigneeEmail: null,
    parentId: null,
    projectId: "hub-p1",
    updatedAt: "2026-12-03T10:00:00.000Z",
    archivedAt: null,
    trashed: false,
    ...over,
  });

  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;

  async function setup(cyclesEnabled: boolean, issue: Partial<HubIssue>) {
    store = createMemoryStore();
    hubIssues = { "hub-i1": hubIssue(issue) };
    linear = fakeLinear({
      markeye: { projects: [], issues: {}, teams: [], fullIssues: hubIssues },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        contexts: { "t-acme": ctx() },
        cycles: { "t-acme": { cyclesEnabled, cycles: [cycle("c1", "2026-12-01", "2026-12-15")] } },
      },
    });
    for (const w of testRegistry().list()) {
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
      registry: testRegistry(),
      ports: linear,
      store,
      guardrails: GUARDRAILS,
      log: recordingLog(),
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    };
  }
  const run = () => syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps);
  const created = () => {
    const w = linear.writes.find((x) => x.kind === "createIssue");
    return w?.kind === "createIssue" ? w.input : undefined;
  };

  beforeEach(async () => {
    await setup(true, { cycle: cycle("h1", "2026-12-01", "2026-12-15") });
  });

  it("puts the copy in the matching client cycle", async () => {
    await run();
    expect(created()?.cycleId).toBe("c1");
  });

  it("takes the copy out of its cycle when the hub issue leaves its cycle", async () => {
    await run();
    hubIssues["hub-i1"] = hubIssue({ cycle: null, title: "Changed" });
    linear.writes.length = 0;
    await run();
    const update = linear.writes.find((w) => w.kind === "updateIssue");
    expect(update?.kind === "updateIssue" && update.input.cycleId).toBeNull();
  });

  it("leaves cycles alone when the client team has no cycles or no matching cycle", async () => {
    await setup(false, { cycle: cycle("h1", "2026-12-01", "2026-12-15") });
    await run();
    expect(Object.keys(created() ?? {})).not.toContain("cycleId");
    await setup(true, { cycle: cycle("h2", "2027-01-05", "2027-01-19") });
    await run();
    expect(Object.keys(created() ?? {})).not.toContain("cycleId");
  });
});
