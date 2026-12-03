import { beforeEach, describe, expect, it } from "vitest";
import { syncCommentBack, syncCommentOut } from "../../src/actions/sync-comment.js";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import type { LinearComment } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { COMMENT_NOTE_CLIENT_REMOVED } from "../../src/domain/comments.js";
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

const hubIssue = (over: Partial<HubIssue> = {}): HubIssue => ({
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

describe("comments back to the hub (T11)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;
  let clientComments: Record<string, LinearComment>;
  let hubComments: Record<string, LinearComment>;

  async function setup(env: Record<string, string> = {}, hubProjectName = "Router Test") {
    store = createMemoryStore();
    hubIssues = { "hub-i1": hubIssue() };
    clientComments = {
      k1: {
        id: "k1",
        body: "Looks good \u2014 ship it",
        issueId: "client-i1",
        authorName: "Ana",
        updatedAt: "2026-12-03T11:00:00.000Z",
      },
    };
    hubComments = {};
    linear = fakeLinear({
      markeye: {
        projects: [{ id: "hub-p1", name: hubProjectName, labelNames: [], teams: [] }],
        issues: {},
        teams: [],
        fullIssues: hubIssues,
        comments: hubComments,
      },
      acme: { projects: [], issues: {}, teams: [], comments: clientComments },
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
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-i1",
      clientId: "client-i1",
      lastHash: "h",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    deps = {
      registry,
      ports: linear,
      store,
      guardrails: GUARDRAILS,
      log: recordingLog(),
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    };
  }

  const back = (id = "k1") =>
    syncCommentBack({ linkId: link.id, clientCommentId: id, clientIssueId: "client-i1" }, deps);

  beforeEach(async () => {
    await setup();
  });

  it("copies a client comment to the hub issue with a From line, text as written", async () => {
    expect(await back()).toMatchObject({ outcome: "created", writes: 1 });
    expect(linear.writes).toEqual([
      {
        slug: "markeye",
        kind: "createComment",
        input: { issueId: "hub-i1", body: "From Ana (acme):\n\nLooks good \u2014 ship it" },
        id: expect.any(String),
      },
    ]);
    const m = await store.findMappingByClientId(link.id, "comment", "k1");
    expect(m).toMatchObject({ lastWrittenSide: "hub" });
  });

  it("updates the hub copy on an edit and writes nothing when the text is the same", async () => {
    await back();
    linear.writes.length = 0;
    expect(await back()).toMatchObject({ outcome: "unchanged", writes: 0 });
    (clientComments.k1 as LinearComment).body = "Edited";
    expect(await back()).toMatchObject({ outcome: "updated" });
    expect(linear.writes[0]).toMatchObject({
      kind: "updateComment",
      body: "From Ana (acme):\n\nEdited",
    });
  });

  it("replaces the hub copy with a note when the client deletes the comment, once", async () => {
    await back();
    delete clientComments.k1;
    linear.writes.length = 0;
    expect(await back()).toMatchObject({ outcome: "redacted" });
    expect(linear.writes).toEqual([
      {
        slug: "markeye",
        kind: "updateComment",
        id: expect.any(String),
        body: COMMENT_NOTE_CLIENT_REMOVED,
      },
    ]);
    expect(await back()).toMatchObject({ outcome: "unchanged" });
  });

  it("never copies the router's copy of a hub comment back", async () => {
    await store.saveMapping({
      linkId: link.id,
      entity: "comment",
      hubId: "hub-k9",
      clientId: "k9",
      lastHash: "x",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    expect(await back("k9")).toMatchObject({ outcome: "skipped_hub_copy" });
    expect(linear.writes).toEqual([]);
  });

  it("never sends a hub copy of a client comment back out", async () => {
    const r = await back();
    const hubCopyId = (await store.findMappingByClientId(link.id, "comment", "k1"))?.hubId ?? "";
    expect(r.outcome).toBe("created");
    hubComments[hubCopyId] = {
      id: hubCopyId,
      body: "From Ana (acme):\n\nLooks good",
      issueId: "hub-i1",
      authorName: "Workspace Router",
      updatedAt: "2026-12-03T12:00:00.000Z",
    };
    linear.writes.length = 0;
    expect(
      await syncCommentOut({ hubCommentId: hubCopyId, hubIssueId: "hub-i1" }, deps),
    ).toMatchObject({ outcome: "skipped_client_origin" });
    expect(linear.writes).toEqual([]);
  });

  it("skips comments on issues with no open mirror or an internal hub issue", async () => {
    expect(
      await syncCommentBack(
        { linkId: link.id, clientCommentId: "k1", clientIssueId: "client-other" },
        deps,
      ),
    ).toMatchObject({ outcome: "skipped_no_mirror" });
    hubIssues["hub-i1"] = hubIssue({ labelNames: ["internal"] });
    expect(await back()).toMatchObject({ outcome: "skipped_no_mirror" });
    expect(linear.writes).toEqual([]);
  });

  it("blocks a hub write in test mode outside Router Test", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, "Especia Build Updates");
    await expect(back()).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
    await setup({ ROUTER_TEST_MODE: "1" });
    expect(await back()).toMatchObject({ outcome: "created" });
  });
});
