import { beforeEach, describe, expect, it } from "vitest";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import {
  syncProjectUpdateOut,
  syncRecentProjectUpdates,
} from "../../src/actions/sync-project-update.js";
import type { LinearProjectUpdate } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { GuardrailError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { HubIssue } from "../../src/domain/mapping.js";
import { UPDATE_NOTE_PRIVATE, UPDATE_NOTE_REMOVED } from "../../src/domain/project-updates.js";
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

const update = (id: string, over: Partial<LinearProjectUpdate> = {}): LinearProjectUpdate => ({
  id,
  projectId: "hub-p1",
  body: "Status: all good.",
  health: "onTrack",
  authorName: "Nihal Mishra",
  updatedAt: "2026-12-06T10:00:00.000Z",
  archivedAt: null,
  ...over,
});

const fullIssue = (id: string, identifier: string, title: string): HubIssue => ({
  id,
  identifier,
  title,
  description: null,
  priority: 0,
  estimate: null,
  dueDate: null,
  state: { name: "Todo", type: "unstarted" },
  labelNames: [],
  assigneeEmail: null,
  parentId: null,
  projectId: null,
  updatedAt: "2026-12-06T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
});

describe("project updates hub to client", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubUpdates: Record<string, LinearProjectUpdate>;
  let clientUpdates: Record<string, LinearProjectUpdate>;

  async function setup(env: Record<string, string> = {}) {
    store = createMemoryStore();
    hubUpdates = { u1: update("u1") };
    clientUpdates = {};
    linear = fakeLinear({
      markeye: {
        projects: [],
        issues: {},
        teams: [],
        projectUpdates: hubUpdates,
        fullIssues: { h4: fullIssue("h4", "ESP-4", "T01 Repo setup") },
      },
      acme: {
        projects: [],
        issues: {},
        teams: [],
        projectUpdates: clientUpdates,
        fullIssues: { c16: fullIssue("c16", "CLI-16", "T01 Repo setup") },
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
      now: () => new Date("2026-12-06T12:00:00.000Z"),
    };
  }
  const run = (id = "u1") => syncProjectUpdateOut({ linkId: link.id, hubUpdateId: id }, deps);
  const copyId = async (id = "u1") =>
    (await store.findMappingByHubId(link.id, "project_update", id))?.clientId ?? "";

  beforeEach(async () => {
    await setup();
  });

  it("copies a new update with its health and a Posted by line", async () => {
    expect(await run()).toEqual({ outcome: "created", writes: 1 });
    expect(linear.writes).toEqual([
      {
        slug: "acme",
        kind: "createProjectUpdate",
        input: {
          projectId: "client-p1",
          body: "Posted by Nihal Mishra:\n\nStatus: all good.",
          health: "onTrack",
        },
        id: await copyId(),
      },
    ]);
  });

  it("is idempotent, and updates the copy when the update is edited", async () => {
    await run();
    expect(await run()).toEqual({ outcome: "unchanged", writes: 0 });
    Object.assign(hubUpdates.u1 ?? {}, {
      body: "Status: late.",
      health: "atRisk",
      updatedAt: "2026-12-06T11:00:00.000Z",
    });
    expect(await run()).toEqual({ outcome: "updated", writes: 1 });
    expect(linear.writes.at(-1)).toEqual({
      slug: "acme",
      kind: "updateProjectUpdate",
      id: await copyId(),
      input: { body: "Posted by Nihal Mishra:\n\nStatus: late.", health: "atRisk" },
    });
  });

  it("points issue links at the client copies", async () => {
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "h4",
      clientId: "c16",
      lastHash: null,
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    Object.assign(hubUpdates.u1 ?? {}, {
      body: "See [ESP-4](https://linear.app/markeye/issue/ESP-4/t01-repo-setup), then ESP-4 again.",
    });
    await run();
    const w = linear.writes[0];
    expect(w?.kind === "createProjectUpdate" && w.input.body).toBe(
      "Posted by Nihal Mishra:\n\nSee [CLI-16](https://linear.app/acme/issue/CLI-16/t01-repo-setup), then CLI-16 again.",
    );
  });

  it("rewrites a copy made under older text rules once, even when the update did not change", async () => {
    await run();
    const m = await store.findMappingByHubId(link.id, "project_update", "u1");
    if (!m) throw new Error("test: no mapping");
    await store.saveMapping({
      ...m,
      lastHash: "old",
      lastFields: { hubUpdatedAt: hubUpdates.u1?.updatedAt },
    });
    expect(await run()).toEqual({ outcome: "updated", writes: 1 });
    expect(await run()).toEqual({ outcome: "unchanged", writes: 0 });
  });

  it("never copies an internal update, and hides a shared one that turns internal", async () => {
    hubUpdates.u2 = update("u2", { body: "[internal] money talk" });
    expect(await run("u2")).toEqual({ outcome: "skipped_internal", writes: 0 });
    await run();
    Object.assign(hubUpdates.u1 ?? {}, {
      body: "[internal] now private",
      updatedAt: "2026-12-06T11:00:00.000Z",
    });
    expect(await run()).toEqual({ outcome: "hidden", writes: 1 });
    expect(clientUpdates[await copyId()]?.body).toBe(UPDATE_NOTE_PRIVATE);
    expect(JSON.stringify(linear.writes)).not.toContain("money talk");
    expect(JSON.stringify(linear.writes)).not.toContain("now private");
    expect(await run()).toEqual({ outcome: "unchanged", writes: 0 });
  });

  it("leaves a note when the hub update is deleted, never deletes", async () => {
    await run();
    delete hubUpdates.u1;
    expect(await run()).toEqual({ outcome: "removed", writes: 1 });
    expect(clientUpdates[await copyId()]?.body).toBe(UPDATE_NOTE_REMOVED);
    expect(linear.writes.map((w) => w.kind)).toEqual([
      "createProjectUpdate",
      "updateProjectUpdate",
    ]);
  });

  it("does not make a copy again when the client removed it", async () => {
    await run();
    delete clientUpdates[await copyId()];
    Object.assign(hubUpdates.u1 ?? {}, { body: "New", updatedAt: "2026-12-06T11:00:00.000Z" });
    expect(await run()).toEqual({ outcome: "skipped_no_mirror", writes: 0 });
    expect(linear.writes).toHaveLength(1);
  });

  it("skips updates of other projects and links that are not active", async () => {
    hubUpdates.u3 = update("u3", { projectId: "hub-other" });
    expect(await run("u3")).toEqual({ outcome: "skipped_no_mirror", writes: 0 });
    await store.updateLink(link.id, { status: "unlinked" });
    expect(await run()).toEqual({ outcome: "skipped_not_linked", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("copies the newest updates oldest first, and refuses test mode outside test workspaces", async () => {
    hubUpdates.u0 = update("u0", { body: "Older", updatedAt: "2026-12-05T10:00:00.000Z" });
    expect(await syncRecentProjectUpdates(link.id, undefined, deps)).toBe(2);
    const bodies = linear.writes.map((w) => (w.kind === "createProjectUpdate" ? w.input.body : ""));
    expect(bodies).toEqual([
      "Posted by Nihal Mishra:\n\nOlder",
      "Posted by Nihal Mishra:\n\nStatus: all good.",
    ]);
    expect(await syncRecentProjectUpdates(link.id, undefined, deps)).toBe(0);

    await setup({ ROUTER_TEST_MODE: "1" });
    const other = await store.createLink({
      hubProjectId: "hub-p2",
      clientSlug: "nosecret",
      clientTeamId: "t-n",
      clientProjectId: "n-p1",
    });
    await store.updateLink(other.id, { status: "active", confirmedBy: "operator" });
    hubUpdates.u1 = update("u1", { projectId: "hub-p2" });
    await expect(
      syncProjectUpdateOut({ linkId: other.id, hubUpdateId: "u1" }, deps),
    ).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
  });
});
