import { beforeEach, describe, expect, it } from "vitest";
import { FOLLOW_UP_JOB } from "../../src/actions/follow-up.js";
import { COPY_ISSUE_JOB } from "../../src/actions/link.js";
import { SYNC_PROJECT_JOB } from "../../src/actions/sync-project.js";
import type { StorePort } from "../../src/adapters/store-port.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";
import { callTool } from "../../src/mcp/server.js";
import { type McpDeps, ROUTER_TOOLS } from "../../src/mcp/tools.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { processNextJob } from "../../src/workers/run-jobs.js";
import { type FakeLinear, type FakeWorkspace, fakeLinear, issue } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};

const ctx = (): ClientContext => ({
  states: [
    { id: "s-backlog", name: "Backlog", type: "backlog", position: 0 },
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-done", name: "Done", type: "completed", position: 2 },
  ],
  labels: [],
  usesEstimates: false,
  members: [],
});

function world(): Record<string, FakeWorkspace> {
  return {
    markeye: {
      teams: [{ id: "t-hub", key: "MRK", name: "Markeye" }],
      projects: [
        { id: "hub-p1", name: "Acme Build", labelNames: [], teams: [{ id: "t-hub", key: "MRK" }] },
      ],
      issues: { "hub-p1": [issue("MRK-1", "Test A"), issue("MRK-2", "Test B")] },
      contexts: { "t-hub": ctx() },
      fullIssues: {},
    },
    acme: {
      teams: [{ id: "t-acme", key: "ACM", name: "Acme" }],
      projects: [],
      issues: {},
      contexts: { "t-acme": ctx() },
    },
  };
}

const tool = (name: string) => {
  const t = ROUTER_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`test: no tool ${name}`);
  return t;
};

describe("MCP tools (T13, T14)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: McpDeps;
  let hubIssues: Record<string, HubIssue>;

  beforeEach(async () => {
    store = createMemoryStore();
    const w = world();
    hubIssues = {};
    w.markeye = { ...(w.markeye as FakeWorkspace), fullIssues: hubIssues };
    linear = fakeLinear(w);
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
    deps = {
      registry,
      ports: linear,
      store,
      guardrails: GUARDRAILS,
      log: recordingLog(),
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    };
  });

  const call = async (name: string, args: Record<string, unknown>, d: McpDeps = deps) => {
    const reply = await callTool(tool(name), args, d);
    const text = reply.content[0]?.text ?? "";
    return { error: reply.isError === true, text, json: reply.isError ? null : JSON.parse(text) };
  };

  it("has one tool per name, every one described", () => {
    const names = ROUTER_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_workspaces",
        "link_client_project",
        "unlink_client_project",
        "sync_status",
        "resync",
        "list_issues",
        "get_issue",
        "create_issue",
        "save_comment",
        "list_projects",
      ]),
    );
    for (const t of ROUTER_TOOLS) expect(t.description.length).toBeGreaterThan(10);
  });

  it("refuses an unknown workspace with the error class and fix line", async () => {
    const r = await call("list_projects", { workspace: "nobody" });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/^ConfigError: /);
    expect(r.text).toContain("Fix: ");
  });

  it("refuses unknown arguments and bad input", async () => {
    expect((await call("list_projects", { workspace: "acme", extra: 1 })).text).toMatch(
      /^Invalid input/,
    );
    expect((await call("unlink_client_project", { link_id: "x" })).text).toMatch(/^Invalid input/);
  });

  it("lists projects and issues of one workspace only", async () => {
    expect((await call("list_projects", { workspace: "markeye" })).json).toHaveLength(1);
    expect((await call("list_projects", { workspace: "acme" })).json).toEqual([]);
    expect(
      (await call("list_issues", { workspace: "markeye", project: "Acme Build" })).json,
    ).toHaveLength(2);
  });

  it("creates an issue in the first unstarted state and queues the follow up sync", async () => {
    const r = await call("create_issue", {
      workspace: "markeye",
      team: "MRK",
      project: "Acme Build",
      title: "From Kiro",
    });
    expect(linear.writes).toHaveLength(1);
    const w = linear.writes[0];
    expect(w?.slug).toBe("markeye");
    expect(w?.kind === "createIssue" && w.input).toMatchObject({
      teamId: "t-hub",
      projectId: "hub-p1",
      title: "From Kiro",
      stateId: "s-todo",
    });
    expect(r.json.sync).toMatch(/^queued RouterFollowUp job/);
    const job = await store.claimJob(new Date("2026-12-03T12:00:00.000Z"));
    expect(job).toMatchObject({
      type: FOLLOW_UP_JOB,
      payload: { kind: "issue", workspace: "markeye" },
    });
  });

  it("says so when there is no database for the follow up sync or the link tools", async () => {
    const local = { ...deps, store: null };
    const r = await call("save_comment", { workspace: "acme", issue_id: "i1", body: "Hi" }, local);
    expect(r.json.sync).toMatch(/^not queued/);
    expect((await call("list_workspaces", {}, local)).json.workspaces[0].liveLinks).toBeNull();
    expect((await call("sync_status", {}, local)).text).toMatch(/^ConfigError: .*hosted MCP/);
  });

  it("links in two steps: a plan that writes nothing, then the exact plan with confirm", async () => {
    const step1 = await call("link_client_project", { hub_project: "Acme Build", client: "acme" });
    expect(step1.json).toMatchObject({ status: "proposed", mode: "new_project" });
    expect(step1.json.hubOnly).toHaveLength(2);
    expect(linear.writes).toEqual([]);
    const wrong = await call("link_client_project", {
      confirm: true,
      link_id: step1.json.linkId,
      plan_hash: "nope",
    });
    expect(wrong.text).toMatch(/^GuardrailError: the plan changed/);
    const step2 = await call("link_client_project", {
      confirm: true,
      link_id: step1.json.linkId,
      plan_hash: step1.json.planHash,
    });
    expect(step2.json).toMatchObject({ status: "active", queued: 2 });
    expect(linear.writes.map((w) => w.kind)).toEqual(["createProject"]);

    const status = await call("sync_status", { link_id: step1.json.linkId });
    expect(status.json.link.status).toBe("active");
    expect(status.json.mapped.issue).toBe(0);
    const listed = await call("list_workspaces", {});
    expect(listed.json.workspaces.find((w: { slug: string }) => w.slug === "acme").liveLinks).toBe(
      1,
    );
  });

  it("resyncs an active link and unlinks it without touching Linear", async () => {
    const step1 = await call("link_client_project", { hub_project: "Acme Build", client: "acme" });
    await call("link_client_project", {
      confirm: true,
      link_id: step1.json.linkId,
      plan_hash: step1.json.planHash,
    });
    linear.writes.length = 0;
    const r = await call("resync", { link_id: step1.json.linkId, confirm: true });
    expect(r.json).toMatchObject({ queuedIssues: 2, queuedProject: true });
    const types: string[] = [];
    for (
      let job = await store.claimJob(new Date("2026-12-04T00:00:00.000Z"));
      job;
      job = await store.claimJob(new Date("2026-12-04T00:00:00.000Z"))
    ) {
      types.push(job.type);
    }
    expect(types.filter((t) => t === COPY_ISSUE_JOB)).toHaveLength(4);
    expect(types).toContain(SYNC_PROJECT_JOB);
    const u = await call("unlink_client_project", { link_id: step1.json.linkId, confirm: true });
    expect(u.json).toMatchObject({ status: "unlinked", changed: true });
    expect(linear.writes).toEqual([]);
    expect((await call("resync", { link_id: step1.json.linkId, confirm: true })).text).toMatch(
      /not active/,
    );
  });

  it("follow up jobs copy an MCP change to the linked workspace (worker)", async () => {
    const step1 = await call("link_client_project", { hub_project: "Acme Build", client: "acme" });
    await call("link_client_project", {
      confirm: true,
      link_id: step1.json.linkId,
      plan_hash: step1.json.planHash,
    });
    const at = new Date("2026-12-04T00:00:00.000Z");
    const workerDeps = { ...deps, store, now: () => at };
    // The first copy jobs name hub issues this fake does not hold: they end as skipped.
    while (await processNextJob(workerDeps)) {}
    hubIssues["hub-x"] = {
      id: "hub-x",
      identifier: "MRK-9",
      title: "Renamed by Kiro",
      description: null,
      priority: 0,
      estimate: null,
      dueDate: null,
      state: { name: "Todo", type: "unstarted" },
      labelNames: [],
      assigneeEmail: null,
      parentId: null,
      projectId: "hub-p1",
      teamId: "t-hub",
      updatedAt: "2026-12-03T12:00:00.000Z",
      archivedAt: null,
      trashed: false,
    };
    linear.writes.length = 0;
    await call("update_issue", {
      workspace: "markeye",
      issue_id: "hub-x",
      title: "Renamed by Kiro",
    });
    expect(linear.writes.map((w) => [w.slug, w.kind])).toEqual([["markeye", "updateIssue"]]);
    const r = await processNextJob(workerDeps);
    expect(r).toMatchObject({ type: FOLLOW_UP_JOB, status: "done", outcome: "created" });
    expect(linear.writes.map((w) => [w.slug, w.kind])).toEqual([
      ["markeye", "updateIssue"],
      ["acme", "createIssue"],
    ]);
  });
});
