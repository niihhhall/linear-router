import { beforeEach, describe, expect, it } from "vitest";
import { syncCommentOut } from "../../src/actions/sync-comment.js";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import type { LinearComment } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { COMMENT_NOTE_PRIVATE, COMMENT_NOTE_REMOVED } from "../../src/domain/comments.js";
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

const issue = (over: Partial<HubIssue> = {}): HubIssue => ({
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

const comment = (over: Partial<LinearComment> = {}): LinearComment => ({
  id: "hub-k1",
  body: "Customer can see this",
  issueId: "hub-i1",
  authorName: "Nihal Mishra",
  updatedAt: "2026-12-03T10:05:00.000Z",
  ...over,
});

describe("syncCommentOut (R9, R10)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let issues: Record<string, HubIssue>;
  let comments: Record<string, LinearComment>;
  let log: ReturnType<typeof recordingLog>;

  async function setup(
    env: Record<string, string> = {},
    guardrails: Guardrails = GUARDRAILS,
    clientSlug = "acme",
  ) {
    store = createMemoryStore();
    issues = { "hub-i1": issue() };
    comments = { "hub-k1": comment() };
    linear = fakeLinear({
      markeye: { projects: [], issues: {}, teams: [], fullIssues: issues, comments },
      acme: { projects: [], issues: {}, teams: [] },
      nosecret: { projects: [], issues: {}, teams: [] },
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
      clientTeamId: "t",
      clientProjectId: "client-p1",
    });
    link = await store.updateLink(created.id, { status: "active" });
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-i1",
      clientId: "client-i1",
      lastHash: "h",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    log = recordingLog();
    deps = { registry, ports: linear, store, guardrails, log };
  }

  const run = () => syncCommentOut({ hubCommentId: "hub-k1", hubIssueId: "hub-i1" }, deps);

  beforeEach(async () => {
    await setup();
  });

  it("copies the comment to the mirror issue with a From line (R9)", async () => {
    const result = await run();
    expect(result).toMatchObject({ outcome: "created", writes: 1 });
    expect(linear.writes).toEqual([
      {
        slug: "acme",
        kind: "createComment",
        input: { issueId: "client-i1", body: "From Nihal Mishra:\n\nCustomer can see this" },
        id: result.clientCommentId,
      },
    ]);
    expect(await store.findMappingByHubId(link.id, "comment", "hub-k1")).toMatchObject({
      clientId: result.clientCommentId,
    });
    expect((await store.listLog({ linkId: link.id })).map((r) => r.step)).toEqual([
      "write.comment.create",
    ]);
  });

  it("writes nothing when the comment did not change, and updates it when it did", async () => {
    const first = await run();
    expect(await run()).toMatchObject({ outcome: "unchanged", writes: 0 });
    comments["hub-k1"] = comment({ body: "Edited text" });
    expect(await run()).toMatchObject({ outcome: "updated", writes: 1 });
    expect(linear.writes.at(-1)).toEqual({
      slug: "acme",
      kind: "updateComment",
      id: first.clientCommentId,
      body: "From Nihal Mishra:\n\nEdited text",
    });
  });

  it("never copies a comment that starts with [internal] (R10)", async () => {
    comments["hub-k1"] = comment({ body: "[internal] our margin is 40%" });
    expect(await run()).toMatchObject({ outcome: "skipped_internal", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("replaces the mirror text with a note when a comment becomes internal, once (R10)", async () => {
    const first = await run();
    comments["hub-k1"] = comment({ body: "[Internal] actually private" });
    expect(await run()).toMatchObject({ outcome: "redacted", writes: 1 });
    expect(linear.writes.at(-1)).toEqual({
      slug: "acme",
      kind: "updateComment",
      id: first.clientCommentId,
      body: COMMENT_NOTE_PRIVATE,
    });
    expect(await run()).toMatchObject({ outcome: "unchanged", writes: 0 });
  });

  it("replaces the mirror text with a note when the hub comment is deleted, and never deletes (R11)", async () => {
    const first = await run();
    delete comments["hub-k1"];
    expect(await run()).toMatchObject({ outcome: "redacted" });
    expect(linear.writes.at(-1)).toEqual({
      slug: "acme",
      kind: "updateComment",
      id: first.clientCommentId,
      body: COMMENT_NOTE_REMOVED,
    });
  });

  it("shares the comment again when it is no longer internal", async () => {
    await run();
    comments["hub-k1"] = comment({ body: "[internal] hide" });
    await run();
    comments["hub-k1"] = comment({ body: "Visible again" });
    expect(await run()).toMatchObject({ outcome: "updated" });
  });

  it("skips comments on an internal issue, and on an issue without a live mirror", async () => {
    issues["hub-i1"] = issue({ labelNames: ["internal"] });
    expect(await run()).toMatchObject({ outcome: "skipped_internal", writes: 0 });
    await setup();
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: "hub-i1",
      clientId: "client-i1",
      lastHash: "canceled",
      lastWrittenAt: null,
      lastWrittenSide: "client",
    });
    expect(await run()).toMatchObject({ outcome: "skipped_no_mirror", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("skips comments on issues outside a linked project", async () => {
    issues["hub-i1"] = issue({ projectId: "hub-other" });
    expect(await run()).toMatchObject({ outcome: "skipped_not_linked", writes: 0 });
    delete issues["hub-i1"];
    expect(await run()).toMatchObject({ outcome: "skipped_not_linked", writes: 0 });
  });

  it("test mode: refuses a client without test: true before any write (R19)", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, GUARDRAILS, "nosecret");
    await expect(run()).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
  });

  it("refuses a write over the hourly cap (R18)", async () => {
    await setup({}, { ...GUARDRAILS, maxWritesPerHourPerWorkspace: 1 });
    await store.appendLog({ linkId: link.id, step: "write.issue.update", result: "ok" });
    await expect(run()).rejects.toThrow(/per hour/);
    expect(linear.writes).toEqual([]);
  });

  it("logs ids and codes, never the comment text (tech rule 8)", async () => {
    await run();
    expect(JSON.stringify(log.lines)).not.toContain("Customer can see this");
  });
});
