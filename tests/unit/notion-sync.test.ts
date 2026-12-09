import { beforeEach, describe, expect, it } from "vitest";
import { NOTION_DASHBOARD_JOB, NOTION_ISSUE_JOB } from "../../src/actions/notion-queue.js";
import { refreshNotionDashboard, syncNotionIssue } from "../../src/actions/notion-sync.js";
import { type SyncDeps, syncIssueOut } from "../../src/actions/sync-issue.js";
import type { LinearComment, ProjectDetails } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { GuardrailError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { type FakeLinear, fakeLinear } from "../support/fake-linear.js";
import { type FakeNotion, fakeNotion } from "../support/fake-notion.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};

const hubIssue = (id: string, over: Partial<HubIssue> = {}): HubIssue => ({
  id,
  identifier: `ESP-${id.length}`,
  title: `Task ${id}`,
  description: "Client: Reads your bank statements.\nTech notes here.",
  priority: 2,
  estimate: null,
  dueDate: "2026-12-10",
  state: { name: "In Progress", type: "started" },
  labelNames: [],
  assigneeEmail: null,
  parentId: null,
  projectId: "hub-p1",
  milestoneName: "M1 Setup",
  updatedAt: "2026-12-09T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
  ...over,
});

const details = (): ProjectDetails => ({
  id: "hub-p1",
  name: "Especia Build Updates",
  labelNames: [],
  description: "Summary",
  content: null,
  status: { id: "st", name: "In Progress", type: "started" },
  updatedAt: "2026-12-09T09:00:00.000Z",
  targetDate: "2026-12-10",
  milestones: [
    {
      id: "m1",
      name: "M1 Setup",
      description: null,
      targetDate: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
});

const context = (): ClientContext => ({
  states: [
    { id: "s-doing", name: "Doing", type: "started", position: 1 },
    { id: "s-cancel", name: "Canceled", type: "canceled", position: 5 },
  ],
  labels: [],
  usesEstimates: false,
  members: [],
});

describe("client dashboards in Notion (Markeye to Notion only)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let notion: FakeNotion;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;
  let comments: Record<string, LinearComment>;

  async function setup(env: Record<string, string> = {}, clientSlug = "acme") {
    store = createMemoryStore();
    hubIssues = { h1: hubIssue("h1"), h2: hubIssue("h2", { labelNames: ["Blocked"] }) };
    comments = {
      c1: {
        id: "c1",
        body: "Looks good",
        issueId: "h1",
        authorName: "Nihal Mishra",
        updatedAt: "2026-12-06T10:00:00.000Z",
        createdAt: "2026-12-06T10:00:00.000Z",
      },
      c2: {
        id: "c2",
        body: "[internal] price talk",
        issueId: "h1",
        authorName: "Nihal Mishra",
        updatedAt: "2026-12-06T11:00:00.000Z",
        createdAt: "2026-12-06T11:00:00.000Z",
      },
    };
    linear = fakeLinear({
      markeye: {
        projects: [{ id: "hub-p1", name: "Especia Build Updates", labelNames: [], teams: [] }],
        issues: {
          "hub-p1": Object.values(hubIssues).map((i) => ({
            id: i.id,
            identifier: i.identifier,
            title: i.title,
            stateType: i.state.type,
            labelNames: i.labelNames,
            updatedAt: i.updatedAt,
            milestoneName: i.milestoneName ?? null,
          })),
        },
        teams: [],
        fullIssues: hubIssues,
        comments,
        details: { "hub-p1": details() },
        projectUpdates: {
          u1: {
            id: "u1",
            projectId: "hub-p1",
            body: "**Done**\n- M1",
            health: "onTrack",
            authorName: "Nihal Mishra",
            updatedAt: "2026-12-06T17:00:00.000Z",
            archivedAt: null,
          },
        },
      },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        contexts: { "t-acme": context() },
        fullIssues: {},
      },
      nosecret: { projects: [], issues: {}, teams: [], contexts: { "t-acme": context() } },
    });
    notion = fakeNotion();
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
      clientSlug,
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
      now: () => new Date("2026-12-09T12:00:00.000Z"),
      notion: { port: notion, parentPageId: "parent-page" },
    };
  }
  const card = (id = "h1") => syncNotionIssue({ linkId: link.id, hubIssueId: id }, deps);
  const cardPage = async (id = "h1") => {
    const m = await store.findMappingByHubId(link.id, "notion_issue", id);
    return m ? notion.pages.get(m.clientId) : undefined;
  };

  beforeEach(async () => {
    await setup();
  });

  it("makes the dashboard once: page, work board and a board view grouped by status", async () => {
    expect(await card("h1")).toMatchObject({ outcome: "created" });
    expect(await card("h2")).toMatchObject({ outcome: "created" });
    expect(notion.writes.filter((w) => w === "createDatabase")).toHaveLength(1);
    // Board first, three more tabs, the charts dashboard and its seven charts.
    expect(notion.views.map((v) => v.type)).toEqual([
      "board",
      "board",
      "table",
      "calendar",
      "dashboard",
      "chart",
      "chart",
      "chart",
      "chart",
      "chart",
      "chart",
      "chart",
    ]);
    expect(notion.views[0]?.configuration).toMatchObject({
      type: "board",
      group_by: { type: "select", property_id: "prop-Status" },
    });
    const dash = [...notion.pages.values()].find((p) => p.parent === "parent-page");
    expect(JSON.stringify(dash?.properties)).toContain("Especia Build Updates");
  });

  it("writes a card in plain words, without internal comments, and only when it changed", async () => {
    await card();
    const page = await cardPage();
    expect(page?.properties.Status).toEqual({ select: { name: "In progress" } });
    expect(page?.properties.Stage).toEqual({ select: { name: "M1 Setup" } });
    expect(JSON.stringify(page?.properties.Summary)).toContain("Reads your bank statements.");
    const inside = JSON.stringify(notion.children.get(page?.id ?? ""));
    expect(inside).toContain("Looks good");
    expect(inside).not.toContain("price talk");
    const before = notion.writes.length;
    expect(await card()).toMatchObject({ outcome: "unchanged" });
    expect(notion.writes.length).toBe(before);
    hubIssues.h1 = hubIssue("h1", {
      state: { name: "Done", type: "completed" },
      updatedAt: "2026-12-09T11:00:00.000Z",
    });
    expect(await card()).toMatchObject({ outcome: "updated" });
    expect((await cardPage())?.properties.Status).toEqual({ select: { name: "Done" } });
  });

  it("never shows an internal issue, and blanks a card that turns internal or leaves", async () => {
    hubIssues.h3 = hubIssue("h3", { labelNames: ["internal"], title: "Secret plan" });
    expect(await card("h3")).toMatchObject({ outcome: "skipped_internal", writes: 0 });
    await card("h1");
    hubIssues.h1 = hubIssue("h1", { labelNames: ["internal"], title: "Now secret" });
    expect(await card("h1")).toMatchObject({ outcome: "removed" });
    const page = await cardPage("h1");
    expect(JSON.stringify(page?.properties)).not.toContain("Now secret");
    expect(JSON.stringify(notion.children.get(page?.id ?? ""))).not.toContain("Looks good");
    expect(page?.properties.Status).toEqual({ select: { name: "Canceled" } });
    expect(JSON.stringify([...notion.pages.values()])).not.toContain("Secret plan");
  });

  it("builds the summary from counted numbers, rewrites only its own sections", async () => {
    await card("h1");
    await card("h2");
    expect(await refreshNotionDashboard({ linkId: link.id }, deps)).toMatchObject({
      outcome: "updated",
    });
    const dash = [...notion.pages.values()].find((p) => p.parent === "parent-page");
    const blocks = notion.children.get(dash?.id ?? "") ?? [];
    const types = blocks.map((b) => b.type);
    expect(types[0]).toBe("callout"); // the intro stays first
    expect(types[1]).toBe("column_list"); // KPI cards
    expect(types.at(-1)).toBe("child_database"); // the work board stays last
    // The charts block sits between the KPI part and the collapsible sections.
    const charts = types.indexOf("child_database");
    expect(charts).toBeGreaterThan(1);
    expect(charts).toBeLessThan(types.length - 1);
    expect(types.slice(charts + 1, -1)).toContain("heading_2");
    const all = JSON.stringify(blocks);
    expect(all).toContain('"content":"0 of 2"');
    expect(all).toContain("Task h2"); // Blocked label: needs your input
    expect(all).toContain("0 of 2 done".replace(" done", ""));
    const before = notion.writes.length;
    expect(await refreshNotionDashboard({ linkId: link.id }, deps)).toMatchObject({
      outcome: "unchanged",
    });
    expect(notion.writes.length).toBe(before);
  });

  it("keeps blocks a person added to the dashboard when it rebuilds", async () => {
    await card("h1");
    await refreshNotionDashboard({ linkId: link.id }, deps);
    const dash = [...notion.pages.values()].find((p) => p.parent === "parent-page");
    const blocks = notion.children.get(dash?.id ?? "") ?? [];
    blocks.splice(1, 0, { id: "mine", type: "paragraph", block: {}, byPerson: true });
    // Forget the summary hash so the router rebuilds its own blocks.
    const m = await store.findMappingByHubId(link.id, "notion_dashboard", "hub-p1");
    if (!m) throw new Error("test: no dashboard mapping");
    await store.saveMapping({ ...m, lastFields: { ...m.lastFields, summaryHash: "old" } });
    expect(await refreshNotionDashboard({ linkId: link.id }, deps)).toMatchObject({
      outcome: "updated",
    });
    const after = notion.children.get(dash?.id ?? "") ?? [];
    expect(after.some((b) => b.id === "mine")).toBe(true);
    expect(after.filter((b) => b.type === "column_list")).toHaveLength(1);
  });

  it("queues Notion jobs after a Linear sync, grouped per time slot", async () => {
    await syncIssueOut({ linkId: link.id, hubIssueId: "h1" }, deps);
    await syncIssueOut({ linkId: link.id, hubIssueId: "h1" }, deps);
    const types: string[] = [];
    for (
      let j = await store.claimJob(new Date("2100-01-01"));
      j;
      j = await store.claimJob(new Date("2100-01-01"))
    ) {
      types.push(j.type);
    }
    expect(types.filter((t) => t === NOTION_ISSUE_JOB)).toHaveLength(1);
    expect(types.filter((t) => t === NOTION_DASHBOARD_JOB)).toHaveLength(1);
  });

  it("does nothing when Notion is off, and follows test mode", async () => {
    const { notion: _off, ...without } = deps;
    expect(await syncNotionIssue({ linkId: link.id, hubIssueId: "h1" }, without)).toEqual({
      outcome: "skipped_off",
      writes: 0,
    });
    await setup({ ROUTER_TEST_MODE: "1" }, "nosecret");
    await expect(card()).rejects.toBeInstanceOf(GuardrailError);
    expect(notion.writes).toEqual([]);
  });
});
