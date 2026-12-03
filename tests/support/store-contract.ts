/**
 * Shared contract for every StorePort. The memory store runs it everywhere; Postgres runs it in CI.
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { StorePort, WorkspaceRecord } from "../../src/adapters/store-port.js";
import { DEFAULT_JOB_LEASE_MS } from "../../src/adapters/store-port.js";
import { ConfigError, GuardrailError } from "../../src/domain/errors.js";

const HUB: WorkspaceRecord = {
  slug: "markeye",
  role: "hub",
  linearOrgId: "org-hub",
  routerUserId: "app-user-hub",
  test: false,
};
const ACME: WorkspaceRecord = {
  slug: "acme",
  role: "client",
  linearOrgId: "org-acme",
  routerUserId: "app-user-acme",
  test: true,
};

const job = (deliveryId: string, payload: unknown = { id: deliveryId }) => ({
  deliveryId,
  sourceSlug: "markeye",
  type: "Issue",
  action: "update",
  payload,
});

async function rejects(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error("test: expected a rejection");
}

/** `fresh` must give an empty store each time. */
export function storeContract(label: string, fresh: () => Promise<StorePort>): void {
  describe(`StorePort contract: ${label}`, () => {
    let store: StorePort;

    beforeEach(async () => {
      store = await fresh();
      await store.upsertWorkspace(HUB);
      await store.upsertWorkspace(ACME);
    });

    it("answers a ping when it is up", async () => {
      await expect(store.ping()).resolves.toBeUndefined();
    });

    describe("workspaces", () => {
      it("stores, reads and updates a workspace", async () => {
        expect(await store.getWorkspace("acme")).toEqual(ACME);
        await store.upsertWorkspace({ ...ACME, routerUserId: "app-user-acme-2" });
        expect((await store.getWorkspace("acme"))?.routerUserId).toBe("app-user-acme-2");
        expect(await store.getWorkspace("nobody")).toBeNull();
      });
    });

    describe("jobs", () => {
      it("stores one job per delivery id (R4)", async () => {
        const first = await store.enqueueJob(job("d-1"));
        const again = await store.enqueueJob(job("d-1", { other: true }));
        expect(first.duplicate).toBe(false);
        expect(again).toEqual({ jobId: first.jobId, duplicate: true });
        const stored = await store.getJob(first.jobId);
        expect(stored?.payload).toEqual({ id: "d-1" });
        expect(stored?.status).toBe("queued");
        expect(stored?.attempts).toBe(0);
      });

      it("fails closed on an unknown source workspace", async () => {
        const err = await rejects(store.enqueueJob({ ...job("d-x"), sourceSlug: "nobody" }));
        expect(err).toBeInstanceOf(ConfigError);
      });

      it("keeps the payload exactly", async () => {
        const payload = { a: [1, "two", null], b: { c: true }, text: "Hello, world" };
        const { jobId } = await store.enqueueJob(job("d-p", payload));
        expect((await store.getJob(jobId))?.payload).toEqual(payload);
      });

      it("claims the oldest ready job and counts the attempt", async () => {
        const a = await store.enqueueJob(job("d-a"));
        const b = await store.enqueueJob(job("d-b"));
        const now = new Date(Date.now() + 1000);
        const first = await store.claimJob(now);
        expect(first?.id).toBe(a.jobId);
        expect(first?.status).toBe("running");
        expect(first?.attempts).toBe(1);
        expect((await store.claimJob(now))?.id).toBe(b.jobId);
        expect(await store.claimJob(now)).toBeNull();
      });

      it("does not claim a job before its run time", async () => {
        const later = new Date(Date.now() + 60_000);
        const { jobId } = await store.enqueueJob(job("d-later"), later);
        expect(await store.claimJob(new Date(later.getTime() - 1))).toBeNull();
        expect((await store.claimJob(new Date(later.getTime() + 1)))?.id).toBe(jobId);
      });

      it("gives a job to one claimer only", async () => {
        await store.enqueueJob(job("d-one"));
        const now = new Date(Date.now() + 1000);
        const claims = await Promise.all([
          store.claimJob(now),
          store.claimJob(now),
          store.claimJob(now),
        ]);
        expect(claims.filter((c) => c !== null)).toHaveLength(1);
      });

      it("marks a job done or skipped, and it is not claimed again", async () => {
        const a = await store.enqueueJob(job("d-done"));
        const b = await store.enqueueJob(job("d-skip"));
        const now = new Date(Date.now() + 1000);
        await store.claimJob(now);
        await store.claimJob(now);
        await store.completeJob(a.jobId, "done");
        await store.completeJob(b.jobId, "skipped");
        expect((await store.getJob(a.jobId))?.status).toBe("done");
        expect((await store.getJob(b.jobId))?.status).toBe("skipped");
        expect(await store.claimJob(new Date(now.getTime() + DEFAULT_JOB_LEASE_MS * 2))).toBeNull();
      });

      it("only finishes a running job", async () => {
        const { jobId } = await store.enqueueJob(job("d-not-running"));
        expect(await rejects(store.completeJob(jobId, "done"))).toBeInstanceOf(GuardrailError);
        expect(await rejects(store.failJob(jobId, "LinearError"))).toBeInstanceOf(GuardrailError);
        expect(await rejects(store.retryJob(jobId, "LinearError", new Date()))).toBeInstanceOf(
          GuardrailError,
        );
        expect(
          await rejects(store.completeJob("00000000-0000-4000-8000-000000000000", "done")),
        ).toBeInstanceOf(GuardrailError);
      });

      it("puts a job back for a retry at a later time", async () => {
        const { jobId } = await store.enqueueJob(job("d-retry"));
        const now = new Date(Date.now() + 1000);
        await store.claimJob(now);
        const later = new Date(now.getTime() + 30_000);
        await store.retryJob(jobId, "RateLimitError", later);
        const waiting = await store.getJob(jobId);
        expect(waiting?.status).toBe("queued");
        expect(waiting?.errorClass).toBe("RateLimitError");
        expect(await store.claimJob(new Date(later.getTime() - 1))).toBeNull();
        const again = await store.claimJob(new Date(later.getTime() + 1));
        expect(again?.id).toBe(jobId);
        expect(again?.attempts).toBe(2);
      });

      it("marks a job failed with its error class", async () => {
        const { jobId } = await store.enqueueJob(job("d-fail"));
        await store.claimJob(new Date(Date.now() + 1000));
        await store.failJob(jobId, "MappingError");
        const failed = await store.getJob(jobId);
        expect(failed?.status).toBe("failed");
        expect(failed?.errorClass).toBe("MappingError");
      });

      it("claims a running job again after its lease ends (worker crash)", async () => {
        const { jobId } = await store.enqueueJob(job("d-stuck"));
        const start = new Date(Date.now() + 1000);
        await store.claimJob(start, 5_000);
        expect(await store.claimJob(new Date(start.getTime() + 4_000), 5_000)).toBeNull();
        const again = await store.claimJob(new Date(start.getTime() + 5_001), 5_000);
        expect(again?.id).toBe(jobId);
        expect(again?.attempts).toBe(2);
      });
    });

    describe("links (R7)", () => {
      const newLink = { hubProjectId: "hub-p1", clientSlug: "acme", clientTeamId: "team-a" };

      it("creates a proposed link and finds it by hub project", async () => {
        const link = await store.createLink(newLink);
        expect(link).toMatchObject({
          hubProjectId: "hub-p1",
          clientSlug: "acme",
          clientTeamId: "team-a",
          clientProjectId: null,
          status: "proposed",
          confirmedBy: null,
        });
        expect(await store.getLink(link.id)).toEqual(link);
        expect(await store.findLiveLinkByHubProject("hub-p1")).toEqual(link);
        expect(await store.findLiveLinkByHubProject("hub-other")).toBeNull();
      });

      it("lists live links oldest first, by client, or all (T14)", async () => {
        const a = await store.createLink({ ...newLink, clientProjectId: "client-p1" });
        const b = await store.createLink({
          hubProjectId: "hub-p2",
          clientSlug: "acme",
          clientTeamId: "team-a",
          clientProjectId: "client-p2",
        });
        await store.updateLink(a.id, { status: "unlinked" });
        expect((await store.listLinks()).map((l) => l.id)).toEqual([b.id]);
        expect((await store.listLinks({ all: true })).map((l) => l.id)).toEqual([a.id, b.id]);
        expect(await store.listLinks({ clientSlug: "other" })).toEqual([]);
        expect((await store.listLinks({ clientSlug: "acme" })).map((l) => l.id)).toEqual([b.id]);
      });

      it("keeps a catch-up cursor per link and side (T16)", async () => {
        const link = await store.createLink({ ...newLink, clientProjectId: "client-p1" });
        expect(await store.getCursor(link.id, "hub")).toBeNull();
        const a = new Date("2026-12-03T10:00:00.000Z");
        const b = new Date("2026-12-03T11:00:00.000Z");
        await store.setCursor(link.id, "hub", a);
        await store.setCursor(link.id, "client", b);
        await store.setCursor(link.id, "hub", b);
        expect((await store.getCursor(link.id, "hub"))?.toISOString()).toBe(b.toISOString());
        expect((await store.getCursor(link.id, "client"))?.toISOString()).toBe(b.toISOString());
        expect(
          await rejects(store.setCursor("00000000-0000-4000-8000-000000000000", "hub", a)),
        ).toBeInstanceOf(GuardrailError);
      });

      it("finds a live link by client workspace and client project (T11)", async () => {
        const link = await store.createLink({ ...newLink, clientProjectId: "client-p1" });
        expect(await store.findLiveLinkByClientProject("acme", "client-p1")).toEqual(link);
        expect(await store.findLiveLinkByClientProject("other", "client-p1")).toBeNull();
        expect(await store.findLiveLinkByClientProject("acme", "client-p2")).toBeNull();
        await store.updateLink(link.id, { status: "unlinked" });
        expect(await store.findLiveLinkByClientProject("acme", "client-p1")).toBeNull();
      });

      it("allows one live link per hub project", async () => {
        await store.createLink(newLink);
        const err = await rejects(store.createLink({ ...newLink, clientTeamId: "team-b" }));
        expect(err).toBeInstanceOf(GuardrailError);
      });

      it("allows a new link after the old one is unlinked", async () => {
        const old = await store.createLink(newLink);
        await store.updateLink(old.id, { status: "unlinked" });
        const next = await store.createLink(newLink);
        expect(next.id).not.toBe(old.id);
        expect((await store.findLiveLinkByHubProject("hub-p1"))?.id).toBe(next.id);
      });

      it("never links one client project to two hub projects", async () => {
        await store.createLink({ ...newLink, clientProjectId: "client-p1" });
        const err = await rejects(
          store.createLink({ ...newLink, hubProjectId: "hub-p2", clientProjectId: "client-p1" }),
        );
        expect(err).toBeInstanceOf(GuardrailError);
      });

      it("updates status, client project and who confirmed", async () => {
        const link = await store.createLink(newLink);
        const updated = await store.updateLink(link.id, {
          status: "active",
          clientProjectId: "client-p9",
          confirmedBy: "operator",
        });
        expect(updated).toMatchObject({
          status: "active",
          clientProjectId: "client-p9",
          confirmedBy: "operator",
        });
        expect(await store.getLink(link.id)).toEqual(updated);
      });

      it("fails on an unknown link or client workspace", async () => {
        expect(
          await rejects(
            store.updateLink("00000000-0000-4000-8000-000000000000", { status: "active" }),
          ),
        ).toBeInstanceOf(GuardrailError);
        expect(
          await rejects(store.createLink({ ...newLink, clientSlug: "nobody" })),
        ).toBeInstanceOf(ConfigError);
      });
    });

    describe("entity map", () => {
      it("finds a mapping from either side and updates it", async () => {
        const link = await store.createLink({
          hubProjectId: "hub-p1",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const mapping = {
          linkId: link.id,
          entity: "issue" as const,
          hubId: "hub-i1",
          clientId: "client-i1",
          lastHash: "h1",
          lastWrittenAt: new Date("2026-12-03T10:00:00.000Z"),
          lastWrittenSide: "client" as const,
        };
        await store.saveMapping(mapping);
        expect(await store.findMappingByHubId(link.id, "issue", "hub-i1")).toEqual(mapping);
        expect(await store.findMappingByClientId(link.id, "issue", "client-i1")).toEqual(mapping);
        await store.saveMapping({ ...mapping, lastHash: "h2" });
        expect((await store.findMappingByHubId(link.id, "issue", "hub-i1"))?.lastHash).toBe("h2");
        expect(await store.findMappingByHubId(link.id, "comment", "hub-i1")).toBeNull();
      });

      it("keeps last fields when a save leaves them out, and clears them on null (T11)", async () => {
        const link = await store.createLink({
          hubProjectId: "hub-p1",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const base = {
          linkId: link.id,
          entity: "issue" as const,
          hubId: "hub-i1",
          clientId: "client-i1",
          lastHash: "h1",
          lastWrittenAt: null,
          lastWrittenSide: "client" as const,
        };
        const lastFields = {
          hub: { title: "A", priority: 2 },
          client: { title: "A", priority: 2 },
        };
        await store.saveMapping({ ...base, lastFields });
        expect(
          (await store.findMappingByClientId(link.id, "issue", "client-i1"))?.lastFields,
        ).toEqual(lastFields);
        await store.saveMapping({ ...base, lastHash: "h2" });
        expect((await store.findMappingByHubId(link.id, "issue", "hub-i1"))?.lastFields).toEqual(
          lastFields,
        );
        await store.saveMapping({ ...base, lastFields: null });
        expect(await store.findMappingByHubId(link.id, "issue", "hub-i1")).toEqual(base);
      });

      it("never maps one client item to two hub items", async () => {
        const link = await store.createLink({
          hubProjectId: "hub-p1",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const base = {
          linkId: link.id,
          entity: "issue" as const,
          clientId: "client-i1",
          lastHash: null,
          lastWrittenAt: null,
          lastWrittenSide: null,
        };
        await store.saveMapping({ ...base, hubId: "hub-i1" });
        expect(await rejects(store.saveMapping({ ...base, hubId: "hub-i2" }))).toBeInstanceOf(
          GuardrailError,
        );
      });

      it("keeps links apart and fails on an unknown link", async () => {
        const a = await store.createLink({
          hubProjectId: "hub-a",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const b = await store.createLink({
          hubProjectId: "hub-b",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const mapping = {
          linkId: a.id,
          entity: "issue" as const,
          hubId: "x",
          clientId: "y",
          lastHash: null,
          lastWrittenAt: null,
          lastWrittenSide: null,
        };
        await store.saveMapping(mapping);
        expect(await store.findMappingByHubId(b.id, "issue", "x")).toBeNull();
        expect(
          await rejects(
            store.saveMapping({ ...mapping, linkId: "00000000-0000-4000-8000-000000000000" }),
          ),
        ).toBeInstanceOf(GuardrailError);
      });
    });

    describe("counters for caps (R18, R19)", () => {
      it("counts ok writes of one client workspace since a time", async () => {
        await store.upsertWorkspace({
          ...ACME,
          slug: "beta",
          linearOrgId: "org-beta",
          routerUserId: "app-beta",
        });
        const a = await store.createLink({
          hubProjectId: "hub-a",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const b = await store.createLink({
          hubProjectId: "hub-b",
          clientSlug: "beta",
          clientTeamId: "t",
        });
        const before = new Date(Date.now() - 60_000);
        await store.appendLog({ linkId: a.id, step: "write.issue.create", result: "ok" });
        await store.appendLog({ linkId: a.id, step: "write.label.create", result: "ok" });
        await store.appendLog({
          linkId: a.id,
          step: "write.issue.update",
          result: "failed",
          errorClass: "LinearError",
        });
        await store.appendLog({ linkId: a.id, step: "plan.check", result: "ok" });
        await store.appendLog({ linkId: b.id, step: "write.issue.create", result: "ok" });
        expect(await store.countWrites("acme", before)).toBe(2);
        expect(await store.countWrites("beta", before)).toBe(1);
        expect(await store.countWrites("acme", new Date(Date.now() + 60_000))).toBe(0);
        expect(await store.countWrites("nobody", before)).toBe(0);
      });

      it("counts mappings of one link and kind", async () => {
        const a = await store.createLink({
          hubProjectId: "hub-a",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const b = await store.createLink({
          hubProjectId: "hub-b",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const m = (linkId: string, entity: "issue" | "comment", n: number) => ({
          linkId,
          entity,
          hubId: `h${n}`,
          clientId: `c${n}`,
          lastHash: null,
          lastWrittenAt: null,
          lastWrittenSide: null,
        });
        await store.saveMapping(m(a.id, "issue", 1));
        await store.saveMapping(m(a.id, "issue", 2));
        await store.saveMapping(m(a.id, "comment", 3));
        await store.saveMapping(m(b.id, "issue", 4));
        expect(await store.countMappings(a.id, "issue")).toBe(2);
        expect(await store.countMappings(a.id, "comment")).toBe(1);
        expect(await store.countMappings(b.id, "issue")).toBe(1);
      });
    });

    describe("sync log (tech rule 8)", () => {
      it("keeps entries in order with codes, ids and conflict field names", async () => {
        const link = await store.createLink({
          hubProjectId: "hub-p1",
          clientSlug: "acme",
          clientTeamId: "t",
        });
        const { jobId } = await store.enqueueJob(job("d-log"));
        const conflict = {
          fields: ["title", "state"],
          hubUpdatedAt: "2026-12-03T10:00:00.000Z",
          clientUpdatedAt: "2026-12-03T10:00:05.000Z",
          winner: "client" as const,
        };
        await store.appendLog({ jobId, linkId: link.id, step: "write.issue", result: "ok" });
        await store.appendLog({
          jobId,
          linkId: link.id,
          step: "conflict.check",
          result: "conflict",
          conflict,
        });
        await store.appendLog({
          jobId,
          step: "write.comment",
          result: "failed",
          errorClass: "LinearError",
        });
        const byJob = await store.listLog({ jobId });
        expect(byJob.map((r) => r.step)).toEqual([
          "write.issue",
          "conflict.check",
          "write.comment",
        ]);
        expect(byJob[1]?.conflict).toEqual(conflict);
        expect(byJob[2]?.errorClass).toBe("LinearError");
        expect(byJob[2]?.linkId).toBeNull();
        expect((await store.listLog({ linkId: link.id })).map((r) => r.step)).toEqual([
          "write.issue",
          "conflict.check",
        ]);
      });

      it("rejects a step that is not a short code, so no text can land in the log", async () => {
        const err = await rejects(
          store.appendLog({ step: "Customer said: please fix", result: "ok" }),
        );
        expect(err).toBeInstanceOf(GuardrailError);
      });
    });
  });
}
