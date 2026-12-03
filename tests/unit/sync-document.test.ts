import { beforeEach, describe, expect, it } from "vitest";
import { DOCUMENT_NOTE_PRIVATE, syncDocument } from "../../src/actions/sync-document.js";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import type { LinearDocument } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { GuardrailError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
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
const T1 = "2026-12-03T11:00:00.000Z";
const T2 = "2026-12-03T12:00:00.000Z";

const doc = (
  id: string,
  projectId: string,
  over: Partial<LinearDocument> = {},
): LinearDocument => ({
  id,
  title: "Plan",
  content: "Text",
  projectId,
  updatedAt: "2026-12-03T10:00:00.000Z",
  archivedAt: null,
  trashed: false,
  ...over,
});

describe("documents both ways (T22, R26)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: SyncDeps;
  let link: Link;
  let hubDocs: Record<string, LinearDocument>;
  let clientDocs: Record<string, LinearDocument>;

  async function setup(env: Record<string, string> = {}, hubName = "Router Test") {
    store = createMemoryStore();
    hubDocs = { d1: doc("d1", "hub-p1") };
    clientDocs = {};
    linear = fakeLinear({
      markeye: {
        projects: [{ id: "hub-p1", name: hubName, labelNames: [], teams: [] }],
        issues: {},
        teams: [],
        documents: hubDocs,
      },
      acme: { projects: [], issues: {}, teams: [], documents: clientDocs },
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
  }
  const run = (source: "hub" | "client", documentId: string) =>
    syncDocument({ linkId: link.id, source, documentId }, deps);
  const copyId = async () =>
    (await store.findMappingByHubId(link.id, "document", "d1"))?.clientId ?? "";

  beforeEach(async () => {
    await setup();
  });

  it("copies a hub document to the client project, then edits both ways", async () => {
    expect(await run("hub", "d1")).toMatchObject({ outcome: "created", writes: 1 });
    expect(linear.writes[0]).toMatchObject({
      slug: "acme",
      kind: "createDocument",
      input: { projectId: "client-p1", title: "Plan", content: "Text" },
    });
    const id = await copyId();
    linear.writes.length = 0;
    expect(await run("hub", "d1")).toMatchObject({ outcome: "unchanged" });
    Object.assign(clientDocs[id] as LinearDocument, { content: "Client text", updatedAt: T1 });
    expect(await run("client", id)).toMatchObject({ outcome: "updated" });
    expect(linear.writes).toEqual([
      { slug: "markeye", kind: "updateDocument", id: "d1", input: { content: "Client text" } },
    ]);
  });

  it("copies a client document to the hub", async () => {
    clientDocs.k1 = doc("k1", "client-p1", { title: "Client notes" });
    expect(await run("client", "k1")).toMatchObject({ outcome: "created" });
    expect(linear.writes[0]).toMatchObject({
      slug: "markeye",
      kind: "createDocument",
      input: { projectId: "hub-p1" },
    });
  });

  it("never copies a hub document whose title starts with [internal]", async () => {
    hubDocs.d1 = doc("d1", "hub-p1", { title: "[internal] Pricing" });
    expect(await run("hub", "d1")).toMatchObject({ outcome: "skipped_internal", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("marks the copy [Removed] when the hub original is deleted, once", async () => {
    await run("hub", "d1");
    const id = await copyId();
    (hubDocs.d1 as LinearDocument).trashed = true;
    linear.writes.length = 0;
    expect(await run("hub", "d1")).toMatchObject({ outcome: "removed" });
    expect(linear.writes).toEqual([
      { slug: "acme", kind: "updateDocument", id, input: { title: "[Removed] Plan" } },
    ]);
    expect(await run("hub", "d1")).toMatchObject({ outcome: "unchanged", writes: 0 });
  });

  it("replaces the client copy's text when the hub document turns internal", async () => {
    await run("hub", "d1");
    Object.assign(hubDocs.d1 as LinearDocument, { title: "[internal] Plan" });
    linear.writes.length = 0;
    await run("hub", "d1");
    const w = linear.writes[0];
    expect(w?.kind === "updateDocument" && w.input).toEqual({
      title: "[Removed] Plan",
      content: DOCUMENT_NOTE_PRIVATE,
    });
  });

  it("leaves the hub original alone when the client deletes its copy", async () => {
    await run("hub", "d1");
    const id = await copyId();
    (clientDocs[id] as LinearDocument).trashed = true;
    linear.writes.length = 0;
    expect(await run("client", id)).toMatchObject({ outcome: "copy_removed", writes: 0 });
    expect(linear.writes).toEqual([]);
  });

  it("blocks a hub document write in test mode outside Router Test", async () => {
    await setup({ ROUTER_TEST_MODE: "1" }, "Other");
    clientDocs.k1 = doc("k1", "client-p1");
    await expect(run("client", "k1")).rejects.toBeInstanceOf(GuardrailError);
    expect(linear.writes).toEqual([]);
  });
});
