import { beforeEach, describe, expect, it } from "vitest";
import { type SyncDeps, syncIssueOut } from "../../src/actions/sync-issue.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { AuthError, GuardrailError, MappingError } from "../../src/domain/errors.js";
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

const hubIssue = (over: Partial<HubIssue> = {}): HubIssue => ({
  id: "hub-i1",
  identifier: "MRK-1",
  title: "Fix the login page",
  description: "Steps",
  priority: 2,
  estimate: null,
  dueDate: null,
  state: { name: "Todo", type: "unstarted" },
  labelNames: ["Bug", "Frontend", "client:acme"],
  assigneeEmail: null,
  parentId: null,
  projectId: "hub-p1",
  updatedAt: "2026-12-03T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
  ...over,
});

const context = (): ClientContext => ({
  states: [
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-doing", name: "Doing", type: "started", position: 2 },
    { id: "s-cancel", name: "Canceled", type: "canceled", position: 5 },
  ],
  labels: [{ id: "l-bug", name: "Bug" }],
  usesEstimates: false,
  members: [],
});

describe("syncIssueOut (R8, R10, R11)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;
  let log: ReturnType<typeof recordingLog>;

  async function setup(
    env: Record<string, string> = {},
    guardrails: Guardrails = GUARDRAILS,
    clientSlug = "acme",
  ) {
    store = createMemoryStore();
    hubIssues = { "hub-i1": hubIssue() };
    linear = fakeLinear({
      markeye: { projects: [], issues: {}, teams: [], fullIssues: hubIssues },
      acme: { projects: [], issues: {}, teams: [], contexts: { "t-acme": context() } },
      nosecret: { projects: [], issues: {}, teams: [], contexts: { "t-acme": context() } },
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
      clientSlug,
      clientTeamId: "t-acme",
      clientProjectId: "client-p1",
    });
    link = await store.updateLink(created.id, { status: "active", confirmedBy: "operator" });
    log = recordingLog();
    deps = {
      registry,
      ports: linear,
      store,
      guardrails,
      log,
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    };
  }

  const run = () => syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps);

  beforeEach(async () => {
    await setup();
  });

  it("copies the issue without the missing labels when the client team forbids label creation", async () => {
    linear.failNext(
      "createIssueLabel",
      new AuthError("You are not allowed to create labels in this team"),
    );
    const result = await run();
    expect(result).toMatchObject({ outcome: "created" });
    expect(linear.writes.map((w) => w.kind)).toEqual(["createIssue"]);
    const create = linear.writes[0];
    expect(create?.kind === "createIssue" && create.input.labelIds).toEqual(["l-bug"]);
    const rows = await store.listLog({ linkId: link.id });
    expect(rows.some((r) => r.step === "skip.label.not_allowed")).toBe(true);

    // A client admin creates the missing label later: the next sync adds it to the copy.
    const added = await linear
      .forWorkspace("acme")
      .createIssueLabel({ teamId: "t-acme", name: "Frontend" });
    linear.writes.length = 0;
    expect(await run()).toMatchObject({ outcome: "updated" });
    const update = linear.writes.find((w) => w.kind === "updateIssue");
    expect(update?.kind === "updateIssue" && update.input.labelIds).toEqual(["l-bug", added.id]);
  });

  it("creates the mirror in the client project with mapped fields and missing labels", async () => {
    const result = await run();
    expect(result).toMatchObject({ outcome: "created", writes: 2 });
    expect(linear.writes.map((w) => w.kind)).toEqual(["createIssueLabel", "createIssue"]);
    const create = linear.writes[1];
    expect(create?.kind === "createIssue" && create.input).toMatchObject({
      teamId: "t-acme",
      projectId: "client-p1",
      title: "Fix the login page",
      description: "Steps",
      stateId: "s-todo",
      labelIds: ["l-bug", "acme-label-1"],
      assigneeId: null,
      parentId: null,
    });
    const mapping = await store.findMappingByHubId(link.id, "issue", "hub-i1");
    expect(mapping).toMatchObject({ clientId: result.clientIssueId, lastWrittenSide: "client" });
    expect(mapping?.lastHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await store.listLog({ linkId: link.id })).map((r) => r.step)).toEqual([
      "write.label.create",
      "write.issue.create",
    ]);
  });

  it("writes nothing when the issue did not change", async () => {
    await run();
    const before = linear.writes.length;
    expect(await run()).toMatchObject({ outcome: "unchanged", writes: 0 });
    expect(linear.writes).toHaveLength(before);
  });

  it("updates the mirror when the issue changed", async () => {
    const first = await run();
    hubIssues["hub-i1"] = hubIssue({
      title: "Fix the login page fast",
      state: { name: "Doing", type: "started" },
    });
    expect(await run()).toMatchObject({ outcome: "updated", writes: 1 });
    const update = linear.writes.at(-1);
    expect(update?.kind === "updateIssue" && update.id).toBe(first.clientIssueId);
    expect(update?.kind === "updateIssue" && update.input).toMatchObject({
      title: "Fix the login page fast",
      stateId: "s-doing",
    });
  });

  it("never copies an internal issue (R10)", async () => {
    hubIssues["hub-i1"] = hubIssue({ labelNames: ["internal"] });
    expect(await run()).toMatchObject({ outcome: "skipped_internal", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("closes the mirror once with one comment when the issue becomes internal (R10)", async () => {
    const first = await run();
    hubIssues["hub-i1"] = hubIssue({ labelNames: ["Internal"] });
    expect(await run()).toMatchObject({ outcome: "canceled", writes: 2 });
    const [update, comment] = linear.writes.slice(-2);
    expect(update?.kind === "updateIssue" && update).toMatchObject({
      id: first.clientIssueId,
      input: { stateId: "s-cancel" },
    });
    expect(comment?.kind === "createComment" && comment.input.issueId).toBe(first.clientIssueId);
    expect(comment?.kind === "createComment" && comment.input.body).not.toMatch(/[\u2013\u2014]/);
    expect(await run()).toMatchObject({ outcome: "unchanged", writes: 0 });
  });

  it("closes the mirror when the hub issue is deleted, archived or moved out, and never deletes (R11)", async () => {
    for (const change of [
      () => delete hubIssues["hub-i1"],
      () => (hubIssues["hub-i1"] = hubIssue({ archivedAt: "2026-12-03T11:00:00.000Z" })),
      () => (hubIssues["hub-i1"] = hubIssue({ trashed: true })),
      () => (hubIssues["hub-i1"] = hubIssue({ projectId: "hub-other" })),
    ]) {
      await setup();
      await run();
      change();
      expect(await run()).toMatchObject({ outcome: "canceled" });
      expect(linear.writes.map((w) => w.kind)).not.toContain("deleteIssue");
    }
  });

  it("does nothing for a deleted issue that has no mirror", async () => {
    delete hubIssues["hub-i1"];
    expect(await run()).toMatchObject({ outcome: "skipped_no_mirror", writes: 0 });
  });

  it("opens the mirror again when a closed issue is shared again", async () => {
    await run();
    hubIssues["hub-i1"] = hubIssue({ labelNames: ["internal"] });
    await run();
    hubIssues["hub-i1"] = hubIssue();
    expect(await run()).toMatchObject({ outcome: "updated" });
    const last = linear.writes.at(-1);
    expect(last?.kind === "updateIssue" && last.input).toMatchObject({ stateId: "s-todo" });
  });

  it("sets the parent when the parent issue is mirrored", async () => {
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-parent",
      clientId: "client-parent",
      lastHash: "x",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    hubIssues["hub-i1"] = hubIssue({ parentId: "hub-parent" });
    await run();
    const create = linear.writes.at(-1);
    expect(create?.kind === "createIssue" && create.input.parentId).toBe("client-parent");
  });

  it("skips a link that is not active, with no writes", async () => {
    await store.updateLink(link.id, { status: "paused" });
    expect(await run()).toMatchObject({ outcome: "skipped_not_linked", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("test mode: refuses a client without test: true before any read or write (R19)", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, GUARDRAILS, "nosecret");
    await expect(run()).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
  });

  it("test mode: refuses a new mirror over the test issue limit, still updates existing ones (R19)", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, { ...GUARDRAILS, testMaxIssuesPerRun: 1 });
    await run();
    hubIssues["hub-i1"] = hubIssue({ title: "changed" });
    expect(await run()).toMatchObject({ outcome: "updated" });
    hubIssues["hub-i2"] = hubIssue({ id: "hub-i2", identifier: "MRK-2" });
    await expect(syncIssueOut({ linkId: link.id, hubIssueId: "hub-i2" }, deps)).rejects.toThrow(
      /test run/,
    );
  });

  it("refuses a job over the write cap (R18)", async () => {
    await setup({}, { ...GUARDRAILS, maxWritesPerJob: 1 });
    await expect(run()).rejects.toThrow(/write cap/);
    expect(linear.writes).toEqual([]);
  });

  it("refuses a write over the hourly cap of the client workspace (R18)", async () => {
    await setup({}, { ...GUARDRAILS, maxWritesPerHourPerWorkspace: 3 });
    for (let i = 0; i < 2; i++)
      await store.appendLog({ linkId: link.id, step: "write.issue.update", result: "ok" });
    await expect(run()).rejects.toThrow(/per hour/);
    expect(linear.writes).toEqual([]);
  });

  it("gives MappingError with no writes when the client team cannot hold the state", async () => {
    hubIssues["hub-i1"] = hubIssue({ state: { name: "Done", type: "completed" } });
    await expect(run()).rejects.toBeInstanceOf(MappingError);
    expect(linear.writes).toEqual([]);
  });

  it("logs ids and codes, never the issue text (tech rule 8)", async () => {
    await run();
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain("Fix the login page");
    expect(text).toContain(link.id);
  });
});
