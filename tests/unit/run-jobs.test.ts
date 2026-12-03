import { beforeEach, describe, expect, it } from "vitest";
import { COPY_ISSUE_JOB } from "../../src/actions/link.js";
import type { LinearComment } from "../../src/adapters/linear-port.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { MappingError, RateLimitError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { JOB_HANDLERS } from "../../src/workers/handlers/index.js";
import { createJobHandlers, type WebhookHandlerSpec } from "../../src/workers/job-handlers.js";
import {
  processNextJob,
  RETRY_DELAYS_MS,
  runWorker,
  type WorkerDeps,
} from "../../src/workers/run-jobs.js";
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

const context = (): ClientContext => ({
  states: [
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-cancel", name: "Canceled", type: "canceled", position: 5 },
  ],
  labels: [],
  usesEstimates: false,
  members: [],
});

describe("worker (T07)", () => {
  let store: StorePort;
  let linear: FakeLinear;
  let deps: WorkerDeps;
  let link: Link;
  let hubIssues: Record<string, HubIssue>;
  let comments: Record<string, LinearComment>;
  let clock: Date;

  beforeEach(async () => {
    clock = new Date("2026-12-03T12:00:00.000Z");
    store = createMemoryStore();
    hubIssues = { "hub-i1": hubIssue() };
    comments = {};
    linear = fakeLinear({
      markeye: {
        projects: [{ id: "hub-p9", name: "New one", labelNames: ["client:acme"], teams: [] }],
        issues: { "hub-p9": [] },
        teams: [],
        fullIssues: hubIssues,
        comments,
      },
      acme: {
        projects: [],
        issues: {},
        teams: [{ id: "t-acme", key: "ACM", name: "Acme" }],
        contexts: { "t-acme": context() },
      },
    });
    const registry = testRegistry();
    for (const w of registry.list()) {
      await store.upsertWorkspace({
        slug: w.slug,
        role: w.role,
        linearOrgId: `o-${w.slug}`,
        routerUserId: `app-${w.slug}`,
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
      now: () => clock,
    };
  });

  const webhook = async (
    deliveryId: string,
    sourceSlug: string,
    type: string,
    action: string,
    payload: Record<string, unknown>,
  ) => (await store.enqueueJob({ deliveryId, sourceSlug, type, action, payload }, clock)).jobId;

  it("returns null when no job is ready", async () => {
    expect(await processNextJob(deps)).toBeNull();
  });

  it("runs a copy job from a confirmed link and marks it done", async () => {
    const id = (
      await store.enqueueJob(
        {
          deliveryId: "c1",
          sourceSlug: "markeye",
          type: COPY_ISSUE_JOB,
          action: "create",
          payload: { linkId: link.id, hubIssueId: "hub-i1" },
        },
        clock,
      )
    ).jobId;
    expect(await processNextJob(deps)).toMatchObject({
      jobId: id,
      status: "done",
      outcome: "created",
    });
    expect(linear.writes.map((w) => w.kind)).toEqual(["createIssue"]);
    expect((await store.getJob(id))?.status).toBe("done");
  });

  it("syncs a hub issue webhook for a linked project", async () => {
    await webhook("w1", "markeye", "Issue", "update", {
      actor: { id: "user-nihal" },
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "created" });
  });

  it("skips a hub issue webhook for a project that is not linked", async () => {
    await webhook("w2", "markeye", "Issue", "update", {
      actor: null,
      data: { id: "hub-i1", projectId: "hub-other" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "skipped", outcome: "not_linked" });
    expect(linear.writes).toEqual([]);
  });

  it("closes the mirror when an issue moves out of a linked project", async () => {
    await webhook("w3", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    await processNextJob(deps);
    hubIssues["hub-i1"] = hubIssue({ projectId: "hub-other" });
    await webhook("w4", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-other" },
      updatedFrom: { projectId: "hub-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "canceled" });
  });

  it("closes the mirror on a remove webhook", async () => {
    await webhook("w5", "markeye", "Issue", "create", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    await processNextJob(deps);
    delete hubIssues["hub-i1"];
    await webhook("w6", "markeye", "Issue", "remove", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({ outcome: "canceled" });
  });

  it("skips the router's own changes in the hub (echo guard, R13)", async () => {
    await webhook("w7", "markeye", "Issue", "update", {
      actor: { id: "app-markeye" },
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "skipped", outcome: "echo" });
    expect(linear.writes).toEqual([]);
  });

  it("sends a client issue webhook of a linked client project to sync back (T11)", async () => {
    await webhook("w8", "acme", "Issue", "update", {
      data: { id: "client-i1", projectId: "client-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({
      status: "skipped",
      outcome: "skipped_no_mirror",
    });
    await webhook("w8b", "acme", "Issue", "update", {
      data: { id: "client-i2", projectId: "client-other" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "skipped", outcome: "not_linked" });
  });

  it("raises one alert for a job that fails for good, none for a retry (T17)", async () => {
    const sent: { errorClass: string; jobId: string; workspace: string }[] = [];
    deps.alerts = { send: async (a) => void sent.push(a) };
    await webhook("al1", "markeye", "Issue", "update", { data: {} });
    expect(await processNextJob(deps)).toMatchObject({
      status: "failed",
      errorClass: "GuardrailError",
    });
    expect(sent).toEqual([
      expect.objectContaining({ errorClass: "GuardrailError", workspace: "markeye" }),
    ]);
    linear.failNext("createIssue", new RateLimitError("limit"));
    await store.enqueueJob(
      {
        deliveryId: "al2",
        sourceSlug: "markeye",
        type: COPY_ISSUE_JOB,
        action: "create",
        payload: { linkId: link.id, hubIssueId: "hub-i1" },
      },
      clock,
    );
    expect(await processNextJob(deps)).toMatchObject({ status: "retry" });
    expect(sent).toHaveLength(1);
  });

  it("routes a client comment webhook by its issue, and skips one off a linked project (T11)", async () => {
    await webhook("w8c", "acme", "Comment", "create", {
      data: { id: "client-k1", issueId: "client-unknown" },
    });
    expect(await processNextJob(deps)).toMatchObject({ status: "skipped", outcome: "not_linked" });
    await webhook("w8d", "acme", "Comment", "create", { data: { id: "client-k2" } });
    expect(await processNextJob(deps)).toMatchObject({
      status: "skipped",
      outcome: "not_on_issue",
    });
  });

  describe("handler registry (Wave 1)", () => {
    const calls: { type: string; side: string; dataId: string }[] = [];
    const clientIssue: WebhookHandlerSpec = {
      kind: "webhook",
      type: "Reaction",
      side: "client",
      handle: async ({ payload, side, job }) => {
        calls.push({ type: job.type, side, dataId: payload.data.id });
        return { status: "done", outcome: "client_test" };
      },
    };
    beforeEach(() => {
      calls.length = 0;
      deps.handlers = createJobHandlers([...JOB_HANDLERS, clientIssue]);
    });

    it("runs a registered client handler with the parsed payload", async () => {
      await webhook("r1", "acme", "Reaction", "update", {
        actor: { id: "user-client" },
        data: { id: "client-i1", projectId: "client-p1" },
      });
      expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "client_test" });
      expect(calls).toEqual([{ type: "Reaction", side: "client", dataId: "client-i1" }]);
    });

    it("skips a client webhook made by the router's app user there (echo guard)", async () => {
      await webhook("r2", "acme", "Reaction", "update", {
        actor: { id: "app-acme" },
        data: { id: "client-i1" },
      });
      expect(await processNextJob(deps)).toMatchObject({ status: "skipped", outcome: "echo" });
      expect(calls).toEqual([]);
    });

    it("keeps unregistered types skipped as before", async () => {
      await webhook("r3", "acme", "Attachment", "update", { data: { id: "d1" } });
      expect(await processNextJob(deps)).toMatchObject({ outcome: "client_side_later" });
      await webhook("r4", "markeye", "Cycle", "update", { data: { id: "c1" } });
      expect(await processNextJob(deps)).toMatchObject({ outcome: "not_handled" });
    });

    it("looks up router jobs by type only, whatever the source", async () => {
      await store.enqueueJob(
        {
          deliveryId: "r5",
          sourceSlug: "acme",
          type: COPY_ISSUE_JOB,
          action: "create",
          payload: { linkId: link.id, hubIssueId: "hub-i1" },
        },
        clock,
      );
      expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "created" });
    });
  });

  it("copies a hub comment on a mirrored issue (T08)", async () => {
    await webhook("w8a", "markeye", "Issue", "create", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    await processNextJob(deps);
    comments.k1 = {
      id: "k1",
      body: "Hello",
      issueId: "hub-i1",
      authorName: "Nihal",
      updatedAt: "2026-12-03T10:00:00.000Z",
    };
    await webhook("w9", "markeye", "Comment", "create", { data: { id: "k1", issueId: "hub-i1" } });
    expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "created" });
    expect(linear.writes.at(-1)).toMatchObject({
      kind: "createComment",
      input: { body: "From Nihal:\n\nHello" },
    });
  });

  it("hides the mirror comment on a remove webhook (T08)", async () => {
    await webhook("w9a", "markeye", "Issue", "create", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    await processNextJob(deps);
    comments.k1 = {
      id: "k1",
      body: "Hello",
      issueId: "hub-i1",
      authorName: "Nihal",
      updatedAt: "2026-12-03T10:00:00.000Z",
    };
    await webhook("w9b", "markeye", "Comment", "create", { data: { id: "k1", issueId: "hub-i1" } });
    await processNextJob(deps);
    delete comments.k1;
    await webhook("w9c", "markeye", "Comment", "remove", { data: { id: "k1", issueId: "hub-i1" } });
    expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "redacted" });
  });

  it("skips a comment webhook without an issue", async () => {
    await webhook("w9d", "markeye", "Comment", "create", { data: { id: "k2" } });
    expect(await processNextJob(deps)).toMatchObject({
      status: "skipped",
      outcome: "not_on_issue",
    });
  });

  it("runs the label trigger for a hub project webhook (R5)", async () => {
    await webhook("w10", "markeye", "Project", "update", { data: { id: "hub-p9" } });
    expect(await processNextJob(deps)).toMatchObject({ status: "done", outcome: "proposed" });
    expect((await store.findLiveLinkByHubProject("hub-p9"))?.status).toBe("proposed");
  });

  it("retries a rate limit later, then fails after the last delay", async () => {
    await webhook("w11", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    for (let i = 0; i < RETRY_DELAYS_MS.length; i++) {
      linear.failNext("createIssue", new RateLimitError("limited"));
      const r = await processNextJob(deps);
      expect(r).toMatchObject({ status: "retry", errorClass: "RateLimitError" });
      clock = new Date(clock.getTime() + (RETRY_DELAYS_MS[i] ?? 0) + 1);
    }
    linear.failNext("createIssue", new RateLimitError("limited"));
    expect(await processNextJob(deps)).toMatchObject({
      status: "failed",
      errorClass: "RateLimitError",
    });
    expect(RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000]);
  });

  it("does not run a retry before its time", async () => {
    const id = await webhook("w12", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    linear.failNext("createIssue", new RateLimitError("limited"));
    await processNextJob(deps);
    expect(await processNextJob(deps)).toBeNull();
    clock = new Date(clock.getTime() + 60_001);
    expect(await processNextJob(deps)).toMatchObject({ jobId: id, status: "done" });
  });

  it("fails at once on a mapping, config, auth or guardrail error, with its class", async () => {
    hubIssues["hub-i1"] = hubIssue({ state: { name: "Done", type: "completed" } });
    const id = await webhook("w13", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    expect(await processNextJob(deps)).toMatchObject({
      status: "failed",
      errorClass: "MappingError",
    });
    expect((await store.getJob(id))?.errorClass).toBe("MappingError");
    expect(new MappingError("x").code).toBe("MappingError");
  });

  it("fails a job whose payload it cannot read", async () => {
    await webhook("w14", "markeye", "Issue", "update", { nothing: true });
    expect(await processNextJob(deps)).toMatchObject({
      status: "failed",
      errorClass: "GuardrailError",
    });
  });

  it("writes the job result to the sync log", async () => {
    const id = await webhook("w15", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    await processNextJob(deps);
    expect((await store.listLog({ jobId: id })).map((r) => [r.step, r.result])).toContainEqual([
      "job.issue",
      "ok",
    ]);
  });

  it("runs jobs until it is stopped", async () => {
    await webhook("w16", "markeye", "Issue", "update", {
      data: { id: "hub-i1", projectId: "hub-p1" },
    });
    const controller = new AbortController();
    let polls = 0;
    await runWorker(deps, {
      signal: controller.signal,
      pollMs: 1,
      sleep: async () => {
        polls += 1;
        if (polls >= 2) controller.abort();
      },
    });
    expect((await store.listLog({})).some((r) => r.step === "job.issue")).toBe(true);
  });
});
