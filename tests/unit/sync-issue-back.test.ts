import { beforeEach, describe, expect, it } from "vitest";
import {
  HUB_CLOSED_HASH,
  type SyncDeps,
  syncIssueBack,
  syncIssueOut,
} from "../../src/actions/sync-issue.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { GuardrailError } from "../../src/domain/errors.js";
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

const T0 = "2026-12-03T10:00:00.000Z";
const T1 = "2026-12-03T11:00:00.000Z";
const T2 = "2026-12-03T12:00:00.000Z";

const hubIssue = (over: Partial<HubIssue> = {}): HubIssue => ({
  id: "hub-i1",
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
  projectId: "hub-p1",
  teamId: "t-hub",
  updatedAt: T0,
  archivedAt: null,
  trashed: false,
  ...over,
});

const hubContext = (): ClientContext => ({
  states: [
    { id: "h-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "h-progress", name: "In Progress", type: "started", position: 2 },
    { id: "h-done", name: "Done", type: "completed", position: 3 },
    { id: "h-cancel", name: "Canceled", type: "canceled", position: 4 },
  ],
  labels: [],
  usesEstimates: true,
  members: [],
});

const clientContext = (): ClientContext => ({
  states: [
    { id: "c-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "c-doing", name: "Doing", type: "started", position: 2 },
    { id: "c-done", name: "Done", type: "completed", position: 3 },
    { id: "c-cancel", name: "Canceled", type: "canceled", position: 4 },
  ],
  labels: [],
  usesEstimates: false,
  members: [],
});

describe("two way issue sync (T11, R12 to R14)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;
  let clientIssues: Record<string, HubIssue>;
  let clientId: string;

  async function setup(env: Record<string, string> = {}, hubProjectName = "Router Test") {
    store = createMemoryStore();
    hubIssues = { "hub-i1": hubIssue() };
    clientIssues = {};
    linear = fakeLinear({
      markeye: {
        projects: [{ id: "hub-p1", name: hubProjectName, labelNames: [], teams: [] }],
        issues: {},
        teams: [],
        fullIssues: hubIssues,
        contexts: { "t-hub": hubContext() },
      },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        fullIssues: clientIssues,
        contexts: { "t-acme": clientContext() },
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
    // First copy out, then the client issue exists as the router wrote it.
    const r = await syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps);
    clientId = r.clientIssueId ?? "";
    clientIssues[clientId] = hubIssue({ id: clientId, projectId: "client-p1", teamId: "t-acme" });
    linear.writes.length = 0;
  }

  const back = () => syncIssueBack({ linkId: link.id, clientIssueId: clientId }, deps);
  const out = () => syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps);
  const client = (over: Partial<HubIssue>) => {
    clientIssues[clientId] = { ...(clientIssues[clientId] as HubIssue), ...over };
  };
  const hub = (over: Partial<HubIssue>) => {
    hubIssues["hub-i1"] = { ...(hubIssues["hub-i1"] as HubIssue), ...over };
  };

  beforeEach(async () => {
    await setup();
  });

  it("stores the snapshot of both sides when it creates the mirror", async () => {
    const m = await store.findMappingByHubId(link.id, "issue", "hub-i1");
    expect(m?.lastFields).toMatchObject({
      hub: { title: "Fix login", state: { name: "Todo", type: "unstarted" } },
      client: { title: "Fix login", state: { name: "Todo", type: "unstarted" }, estimate: null },
    });
  });

  it("sends a client title and state change to the hub, and only those fields", async () => {
    client({ title: "Fix login fast", state: { name: "Done", type: "completed" }, updatedAt: T1 });
    expect(await back()).toMatchObject({ outcome: "updated_hub", writes: 1 });
    expect(linear.writes).toEqual([
      {
        slug: "markeye",
        kind: "updateIssue",
        id: "hub-i1",
        input: { title: "Fix login fast", stateId: "h-done" },
      },
    ]);
    const m = await store.findMappingByHubId(link.id, "issue", "hub-i1");
    expect(m).toMatchObject({ lastHash: null, lastWrittenSide: "hub" });
    // The same client state again: nothing to write.
    hub({ title: "Fix login fast", state: { name: "Done", type: "completed" }, updatedAt: T1 });
    linear.writes.length = 0;
    expect(await back()).toMatchObject({ outcome: "unchanged", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("refreshes a description copied under older text rules, unless the client edited it", async () => {
    const m = await store.findMappingByHubId(link.id, "issue", "hub-i1");
    if (!m) throw new Error("test: no mapping");
    const snap = m.lastFields as { hub: Record<string, unknown>; client: Record<string, unknown> };
    hub({ description: "Blocks ESP-1" });
    client({ description: "Blocks ESP-1 (old rules)" });
    const old = {
      ...m,
      lastHash: "old",
      lastFields: {
        hub: { ...snap.hub, description: "Blocks ESP-1" },
        client: { ...snap.client, description: "Blocks ESP-1 (old rules)" },
      },
    };
    await store.saveMapping(old);
    expect(await out()).toMatchObject({ outcome: "updated", writes: 1 });
    const w = linear.writes.find((x) => x.slug === "acme");
    expect(w?.kind === "updateIssue" && w.input.description).toBe("Blocks ESP-1");

    // A client edit of the description is not overwritten: it goes back to the hub instead.
    await store.saveMapping(old);
    client({ description: "Client wrote this", updatedAt: T1 });
    linear.writes.length = 0;
    await out();
    const again = linear.writes.find((x) => x.slug === "acme");
    expect(again?.kind === "updateIssue" && "description" in again.input).toBe(false);
    // The copy is not what the hub would write, so the next way out must not skip on the hash.
    expect((await store.findMappingByHubId(link.id, "issue", "hub-i1"))?.lastHash).toBeNull();
  });

  it("never overwrites a client edit that has not come back yet", async () => {
    client({ title: "Client title", updatedAt: T1 });
    hub({ priority: 1, updatedAt: T2 });
    expect(await out()).toMatchObject({ outcome: "updated", writes: 2 });
    const toClient = linear.writes.find((w) => w.slug === "acme");
    const toHub = linear.writes.find((w) => w.slug === "markeye");
    expect(toClient?.kind === "updateIssue" && toClient.input).toMatchObject({ priority: 1 });
    expect(toClient?.kind === "updateIssue" && "title" in toClient.input).toBe(false);
    expect(toHub?.kind === "updateIssue" && toHub.input).toEqual({ title: "Client title" });
  });

  it("lets the newer side win a field both changed and logs the conflict", async () => {
    client({ title: "Client title", updatedAt: T1 });
    hub({ title: "Hub title", updatedAt: T2 });
    await back();
    const toClient = linear.writes.find((w) => w.slug === "acme");
    expect(toClient?.kind === "updateIssue" && toClient.input).toEqual({ title: "Hub title" });
    expect(linear.writes.some((w) => w.slug === "markeye")).toBe(false);
    const rows = await store.listLog({ linkId: link.id });
    expect(rows.find((r) => r.result === "conflict")?.conflict).toEqual({
      fields: ["title"],
      hubUpdatedAt: T2,
      clientUpdatedAt: T1,
      winner: "hub",
    });
  });

  it("closes the hub issue when the client deletes its copy, and never sends it out again", async () => {
    client({ trashed: true, updatedAt: T1 });
    expect(await back()).toMatchObject({ outcome: "closed_hub", writes: 2 });
    expect(linear.writes.map((w) => [w.slug, w.kind])).toEqual([
      ["markeye", "updateIssue"],
      ["markeye", "createComment"],
    ]);
    const first = linear.writes[0];
    expect(first?.kind === "updateIssue" && first.input).toEqual({ stateId: "h-cancel" });
    expect((await store.findMappingByHubId(link.id, "issue", "hub-i1"))?.lastHash).toBe(
      HUB_CLOSED_HASH,
    );
    linear.writes.length = 0;
    hub({ title: "Changed later", updatedAt: T2 });
    expect(await out()).toMatchObject({ outcome: "unchanged" });
    expect(linear.writes).toEqual([]);
  });

  it("treats a move out of the client project like a delete", async () => {
    client({ projectId: "client-other", updatedAt: T1 });
    expect(await back()).toMatchObject({ outcome: "closed_hub" });
  });

  it("skips a client issue with no mirror and a hub issue that is internal", async () => {
    expect(
      await syncIssueBack({ linkId: link.id, clientIssueId: "client-unknown" }, deps),
    ).toMatchObject({ outcome: "skipped_no_mirror" });
    hub({ labelNames: ["internal"] });
    client({ title: "x", updatedAt: T1 });
    expect(await back()).toMatchObject({ outcome: "skipped_no_mirror" });
    expect(linear.writes).toEqual([]);
  });

  describe("test mode (R19)", () => {
    it("writes to the hub inside Router Test", async () => {
      await setup({ ROUTER_TEST_MODE: "1" });
      client({ title: "From client", updatedAt: T1 });
      expect(await back()).toMatchObject({ outcome: "updated_hub" });
    });

    it("blocks a hub write in any other hub project, before any write", async () => {
      await setup({ ROUTER_TEST_MODE: "1" }, "Especia Build Updates");
      client({ title: "From client", updatedAt: T1 });
      await expect(back()).rejects.toBeInstanceOf(GuardrailError);
      expect(linear.writes).toEqual([]);
    });
  });
});
