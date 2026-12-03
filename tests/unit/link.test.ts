import { beforeEach, describe, expect, it } from "vitest";
import {
  confirmLink,
  type LinkDeps,
  onHubProjectChanged,
  previewLink,
  proposeLink,
} from "../../src/actions/link.js";
import type { StorePort } from "../../src/adapters/store-port.js";
import { ConfigError, GuardrailError } from "../../src/domain/errors.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { type FakeWorkspace, fakeLinear, issue } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};

function world(): Record<string, FakeWorkspace> {
  return {
    markeye: {
      teams: [{ id: "t-hub", key: "MRK", name: "Markeye" }],
      projects: [
        {
          id: "hub-p1",
          name: "Acme Build",
          labelNames: ["client:acme"],
          teams: [{ id: "t-hub", key: "MRK" }],
        },
        {
          id: "hub-secret",
          name: "Private",
          labelNames: ["internal"],
          teams: [{ id: "t-hub", key: "MRK" }],
        },
        {
          id: "hub-beta",
          name: "Beta Build",
          labelNames: ["client:nosecret"],
          teams: [{ id: "t-hub", key: "MRK" }],
        },
        {
          id: "hub-two",
          name: "Two clients",
          labelNames: ["client:acme", "client:nosecret"],
          teams: [],
        },
        { id: "hub-plain", name: "Plain", labelNames: [], teams: [] },
      ],
      issues: {
        "hub-p1": [
          issue("MRK-1", "Test A"),
          issue("MRK-2", "Test B"),
          issue("MRK-3", "Test C"),
          issue("MRK-4", "Secret work", "started", ["internal"]),
          issue("MRK-5", "Old work", "completed"),
        ],
      },
    },
    acme: {
      teams: [{ id: "t-acme", key: "ACM", name: "Acme" }],
      projects: [
        {
          id: "acme-p1",
          name: "Acme - Build",
          labelNames: [],
          teams: [{ id: "t-acme", key: "ACM" }],
        },
      ],
      issues: { "acme-p1": [issue("ACM-1", "test a"), issue("ACM-2", "Test D")] },
    },
    nosecret: {
      teams: [
        { id: "t-n1", key: "N1", name: "One" },
        { id: "t-n2", key: "N2", name: "Two" },
      ],
      projects: [],
      issues: {},
    },
  };
}

describe("link actions (R5, R6, R7, R28)", () => {
  let store: StorePort;
  let linear: ReturnType<typeof fakeLinear>;
  let deps: LinkDeps;

  async function setup(env: Record<string, string> = {}, guardrails: Guardrails = GUARDRAILS) {
    store = createMemoryStore();
    linear = fakeLinear(world());
    const registry = testRegistry(env);
    for (const w of registry.list()) {
      await store.upsertWorkspace({
        slug: w.slug,
        role: w.role,
        linearOrgId: `org-${w.slug}`,
        routerUserId: `app-${w.slug}`,
        test: w.test,
      });
    }
    deps = { registry, ports: linear, store, guardrails, log: recordingLog() };
  }

  beforeEach(async () => {
    await setup();
  });

  describe("proposeLink", () => {
    it("proposes a new client project and plans to copy open, non-internal issues", async () => {
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      expect(p.mode).toBe("new_project");
      expect(p.link).toMatchObject({
        status: "proposed",
        clientSlug: "acme",
        clientTeamId: "t-acme",
        clientProjectId: null,
      });
      expect(p.clientTeamKey).toBe("ACM");
      expect(p.plan.hubOnly.map((i) => i.identifier)).toEqual(["MRK-1", "MRK-2", "MRK-3"]);
      expect(p.plan.skipped).toMatchObject({ hubInternal: 1, hubClosed: 1 });
      expect(linear.writes).toEqual([]);
    });

    it("proposes a link to an existing client project with a title match plan (R28)", async () => {
      const p = await proposeLink(
        { hubProjectId: "hub-p1", clientSlug: "acme", clientProjectId: "acme-p1" },
        deps,
      );
      expect(p.mode).toBe("existing_project");
      expect(p.link.clientProjectId).toBe("acme-p1");
      expect(p.plan.matched.map((m) => [m.hub.identifier, m.client.identifier])).toEqual([
        ["MRK-1", "ACM-1"],
      ]);
      expect(p.plan.hubOnly.map((i) => i.identifier)).toEqual(["MRK-2", "MRK-3"]);
      expect(p.plan.clientOnly.map((i) => i.identifier)).toEqual(["ACM-2"]);
      expect(linear.writes).toEqual([]);
    });

    it("fails closed on an unknown client and refuses the hub as a client", async () => {
      await expect(
        proposeLink({ hubProjectId: "hub-p1", clientSlug: "nobody" }, deps),
      ).rejects.toBeInstanceOf(ConfigError);
      await expect(
        proposeLink({ hubProjectId: "hub-p1", clientSlug: "markeye" }, deps),
      ).rejects.toBeInstanceOf(GuardrailError);
    });

    it("refuses a missing hub project, an internal project and a label for another client", async () => {
      await expect(
        proposeLink({ hubProjectId: "missing", clientSlug: "acme" }, deps),
      ).rejects.toThrow(/hub project/);
      await expect(
        proposeLink({ hubProjectId: "hub-secret", clientSlug: "acme" }, deps),
      ).rejects.toThrow(/internal/);
      await expect(
        proposeLink({ hubProjectId: "hub-beta", clientSlug: "acme" }, deps),
      ).rejects.toThrow(/client:nosecret/);
    });

    it("returns the same proposal again for the same client, and refuses another client (R7)", async () => {
      const first = await proposeLink({ hubProjectId: "hub-plain", clientSlug: "acme" }, deps);
      const again = await proposeLink({ hubProjectId: "hub-plain", clientSlug: "acme" }, deps);
      expect(again.link.id).toBe(first.link.id);
      await expect(
        proposeLink(
          { hubProjectId: "hub-plain", clientSlug: "nosecret", clientTeamKey: "N1" },
          deps,
        ),
      ).rejects.toBeInstanceOf(GuardrailError);
    });

    it("asks for a team when the client workspace has more than one", async () => {
      await expect(
        proposeLink({ hubProjectId: "hub-beta", clientSlug: "nosecret" }, deps),
      ).rejects.toThrow(/team/);
      const p = await proposeLink(
        { hubProjectId: "hub-beta", clientSlug: "nosecret", clientTeamKey: "n2" },
        deps,
      );
      expect(p.link.clientTeamId).toBe("t-n2");
      await expect(
        proposeLink(
          { hubProjectId: "hub-plain", clientSlug: "nosecret", clientTeamKey: "ZZ" },
          deps,
        ),
      ).rejects.toThrow(/ZZ/);
    });

    it("refuses an existing client project that the app cannot find", async () => {
      await expect(
        proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme", clientProjectId: "nope" }, deps),
      ).rejects.toThrow(/client project/);
    });
  });

  describe("previewLink", () => {
    it("builds the plan again from Linear", async () => {
      const p = await proposeLink(
        { hubProjectId: "hub-p1", clientSlug: "acme", clientProjectId: "acme-p1" },
        deps,
      );
      const again = await previewLink(p.link.id, deps);
      expect(again.plan.hash).toBe(p.plan.hash);
      expect(again.hubProjectName).toBe("Acme Build");
    });

    it("refuses an unknown link", async () => {
      await expect(
        previewLink("00000000-0000-4000-8000-000000000000", deps),
      ).rejects.toBeInstanceOf(GuardrailError);
    });
  });

  describe("confirmLink", () => {
    it("refuses a plan hash that is not the current plan, and writes nothing", async () => {
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      await expect(
        confirmLink(p.link.id, { planHash: "000000000000", confirmedBy: "operator" }, deps),
      ).rejects.toThrow(/plan changed/);
      expect(linear.writes).toEqual([]);
      expect((await store.getLink(p.link.id))?.status).toBe("proposed");
    });

    it("new project: creates the mirror project once, queues one copy job per hub only issue, activates", async () => {
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      const result = await confirmLink(
        p.link.id,
        { planHash: p.plan.hash, confirmedBy: "operator" },
        deps,
      );
      expect(linear.writes).toEqual([
        { slug: "acme", kind: "createProject", input: { name: "Acme Build", teamId: "t-acme" } },
      ]);
      expect(result.link).toMatchObject({
        status: "active",
        confirmedBy: "operator",
        clientProjectId: "acme-created-1",
      });
      expect(result.queued).toBe(3);
      expect(result.matched).toBe(0);
      const jobs = [];
      for (
        let job = await store.claimJob(new Date(Date.now() + 1000));
        job;
        job = await store.claimJob(new Date(Date.now() + 1000))
      ) {
        jobs.push(job);
      }
      expect(jobs.map((j) => [j.type, j.action, j.sourceSlug])).toEqual([
        ["RouterCopyIssue", "create", "markeye"],
        ["RouterCopyIssue", "create", "markeye"],
        ["RouterCopyIssue", "create", "markeye"],
      ]);
      expect(jobs.map((j) => (j.payload as { hubIssueId: string }).hubIssueId)).toEqual([
        "id-MRK-1",
        "id-MRK-2",
        "id-MRK-3",
      ]);
    });

    it("existing project: joins matched pairs with no write and queues only hub only issues", async () => {
      const p = await proposeLink(
        { hubProjectId: "hub-p1", clientSlug: "acme", clientProjectId: "acme-p1" },
        deps,
      );
      const result = await confirmLink(
        p.link.id,
        { planHash: p.plan.hash, confirmedBy: "operator" },
        deps,
      );
      expect(linear.writes).toEqual([]);
      expect(result).toMatchObject({ matched: 1, queued: 2 });
      const mapping = await store.findMappingByHubId(p.link.id, "issue", "id-MRK-1");
      expect(mapping).toMatchObject({
        clientId: "id-ACM-1",
        lastHash: null,
        lastWrittenSide: null,
      });
      expect(await store.findMappingByClientId(p.link.id, "issue", "id-ACM-2")).toBeNull();
    });

    it("can run again after a stop half way, without a second project", async () => {
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      const failingStore: StorePort = {
        ...store,
        enqueueJob: async () => {
          throw new Error("connection reset");
        },
      };
      await expect(
        confirmLink(
          p.link.id,
          { planHash: p.plan.hash, confirmedBy: "operator" },
          { ...deps, store: failingStore },
        ),
      ).rejects.toThrow();
      const half = await store.getLink(p.link.id);
      expect(half?.status).toBe("proposed");
      expect(half?.clientProjectId).toBe("acme-created-1");
      const again = await previewLink(p.link.id, deps);
      const result = await confirmLink(
        p.link.id,
        { planHash: again.plan.hash, confirmedBy: "operator" },
        deps,
      );
      expect(linear.writes).toHaveLength(1);
      expect(result.link.status).toBe("active");
      expect(again.plan.hash).toBe(p.plan.hash);
    });

    it("refuses a link that is not proposed", async () => {
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      await confirmLink(p.link.id, { planHash: p.plan.hash, confirmedBy: "operator" }, deps);
      await expect(
        confirmLink(p.link.id, { planHash: p.plan.hash, confirmedBy: "operator" }, deps),
      ).rejects.toThrow(/not proposed/);
    });

    it("test mode: refuses a client without test: true before any write (R19)", async () => {
      await setup({ ROUTER_TEST_MODE: "1" });
      const p = await proposeLink(
        { hubProjectId: "hub-beta", clientSlug: "nosecret", clientTeamKey: "N1" },
        deps,
      );
      await expect(
        confirmLink(p.link.id, { planHash: p.plan.hash, confirmedBy: "operator" }, deps),
      ).rejects.toThrow(/test mode/);
      expect(linear.writes).toEqual([]);
    });

    it("test mode: refuses more than the test issue limit (R19)", async () => {
      await setup({ ROUTER_TEST_MODE: "1" }, { ...GUARDRAILS, testMaxIssuesPerRun: 2 });
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      await expect(
        confirmLink(p.link.id, { planHash: p.plan.hash, confirmedBy: "operator" }, deps),
      ).rejects.toThrow(/test run/);
      expect(linear.writes).toEqual([]);
    });

    it("refuses a first copy bigger than the write cap (R18)", async () => {
      await setup({}, { ...GUARDRAILS, maxWritesPerJob: 3 });
      const p = await proposeLink({ hubProjectId: "hub-p1", clientSlug: "acme" }, deps);
      await expect(
        confirmLink(p.link.id, { planHash: p.plan.hash, confirmedBy: "operator" }, deps),
      ).rejects.toThrow(/write cap/);
      expect(linear.writes).toEqual([]);
    });
  });

  describe("onHubProjectChanged (label trigger, R5)", () => {
    it("proposes a link when the hub project has a client label, once", async () => {
      const first = await onHubProjectChanged({ projectId: "hub-p1" }, deps);
      const again = await onHubProjectChanged({ projectId: "hub-p1" }, deps);
      expect(first).toMatchObject({ outcome: "proposed" });
      const firstLinkId = "linkId" in first ? first.linkId : "missing";
      expect(again).toMatchObject({ outcome: "proposed", linkId: firstLinkId });
      expect(linear.writes).toEqual([]);
    });

    it("does nothing for a project without a client label", async () => {
      expect(await onHubProjectChanged({ projectId: "hub-plain" }, deps)).toEqual({
        outcome: "no_client_label",
      });
    });

    it("refuses two client labels and logs the error class", async () => {
      const log = recordingLog();
      const result = await onHubProjectChanged({ projectId: "hub-two" }, { ...deps, log });
      expect(result).toEqual({ outcome: "refused", errorClass: "GuardrailError" });
      expect(
        log.lines.some(
          (l) => l.event === "link.trigger_refused" && l.fields.errorClass === "GuardrailError",
        ),
      ).toBe(true);
    });

    it("refuses when the team must be named, and leaves it to the operator", async () => {
      expect(await onHubProjectChanged({ projectId: "hub-beta" }, deps)).toEqual({
        outcome: "refused",
        errorClass: "GuardrailError",
      });
    });
  });
});
