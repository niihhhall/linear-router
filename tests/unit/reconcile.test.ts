import { beforeEach, describe, expect, it } from "vitest";
import { FOLLOW_UP_JOB } from "../../src/actions/follow-up.js";
import { COPY_ISSUE_JOB } from "../../src/actions/link.js";
import { reconcileLinks } from "../../src/actions/reconcile.js";
import type { SyncDeps } from "../../src/actions/sync-issue.js";
import { SYNC_PROJECT_JOB } from "../../src/actions/sync-project.js";
import type { LinearIssueSummary } from "../../src/adapters/linear-port.js";
import type { Job, Link, StorePort } from "../../src/adapters/store-port.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { runReconcileLoop } from "../../src/workers/reconcile-loop.js";
import { fakeLinear } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};
const sum = (id: string, updatedAt: string): LinearIssueSummary => ({
  id,
  identifier: id.toUpperCase(),
  title: id,
  stateType: "unstarted",
  labelNames: [],
  updatedAt,
});

describe("catch-up (T16, R20)", () => {
  let store: StorePort;
  let deps: SyncDeps;
  let link: Link;
  let hubIssues: LinearIssueSummary[];
  let clientIssues: LinearIssueSummary[];
  let clock: Date;

  beforeEach(async () => {
    store = createMemoryStore();
    clock = new Date("2026-12-03T12:00:00.000Z");
    hubIssues = [sum("h1", "2026-12-03T11:00:00.000Z")];
    clientIssues = [sum("c1", "2026-12-03T11:00:00.000Z")];
    const linear = fakeLinear({
      markeye: { projects: [], issues: { "hub-p1": hubIssues }, teams: [] },
      acme: { projects: [], issues: { "client-p1": clientIssues }, teams: [] },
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
      now: () => clock,
    };
  });

  const drain = async (): Promise<Job[]> => {
    const out: Job[] = [];
    for (
      let j = await store.claimJob(new Date("2027-01-01"));
      j;
      j = await store.claimJob(new Date("2027-01-01"))
    ) {
      out.push(j);
      await store.completeJob(j.id, "done");
    }
    return out;
  };

  it("sets the cursors on the first run and queues only the project job", async () => {
    expect(await reconcileLinks(deps)).toMatchObject({ links: 1, queued: 1, failedLinks: 0 });
    expect((await drain()).map((j) => j.type)).toEqual([SYNC_PROJECT_JOB]);
    expect(await store.getCursor(link.id, "hub")).not.toBeNull();
  });

  it("queues a sync for each issue changed since the cursor, once", async () => {
    await reconcileLinks(deps);
    await drain();
    hubIssues.push(sum("h2", "2026-12-03T12:10:00.000Z"));
    clientIssues.push(sum("c2", "2026-12-03T12:11:00.000Z"));
    clock = new Date("2026-12-03T12:15:00.000Z");
    await reconcileLinks(deps);
    const jobs = await drain();
    expect(jobs.find((j) => j.type === COPY_ISSUE_JOB)?.payload).toEqual({
      linkId: link.id,
      hubIssueId: "h2",
    });
    expect(jobs.find((j) => j.type === FOLLOW_UP_JOB)?.payload).toEqual({
      kind: "issue",
      workspace: "acme",
      id: "c2",
    });
    expect(jobs.map((j) => j.type).sort()).toEqual(
      [COPY_ISSUE_JOB, FOLLOW_UP_JOB, SYNC_PROJECT_JOB].sort(),
    );
    // The next run in the same slot queues nothing again.
    await reconcileLinks(deps);
    expect(await drain()).toEqual([]);
  });

  it("skips links that are not active and goes on after a failing link", async () => {
    await store.updateLink(link.id, { status: "paused" });
    expect(await reconcileLinks(deps)).toMatchObject({ links: 0 });
    await store.updateLink(link.id, { status: "active" });
    const broken = await store.createLink({
      hubProjectId: "hub-gone",
      clientSlug: "nosecret",
      clientTeamId: "t",
      clientProjectId: "x",
    });
    await store.updateLink(broken.id, { status: "active" });
    const r = await reconcileLinks(deps);
    expect(r).toMatchObject({ links: 2, failedLinks: 1 });
  });

  it("runs in a loop until stopped", async () => {
    const controller = new AbortController();
    let runs = 0;
    await runReconcileLoop(
      {
        ...deps,
        log: { ...deps.log, info: (e: string) => void (e === "reconcile.done" && runs++) },
      } as never,
      {
        signal: controller.signal,
        sleep: async () => {
          if (runs >= 2) controller.abort();
        },
      },
    );
    expect(runs).toBe(2);
  });
});
