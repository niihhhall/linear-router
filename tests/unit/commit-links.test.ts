import { describe, expect, it } from "vitest";
import { type SyncDeps, syncIssueOut } from "../../src/actions/sync-issue.js";
import type { Link, StorePort } from "../../src/adapters/store-port.js";
import { clientCommitUrl, commitLinksToAdd } from "../../src/domain/commit-links.js";
import type { Guardrails } from "../../src/domain/guardrails.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";
import { createRegistry, type RepoPair, type WorkspaceConfig } from "../../src/domain/registry.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { type FakeLinear, fakeLinear } from "../support/fake-linear.js";
import { recordingLog, TEST_WORKSPACES } from "../support/fakes.js";

const PAIRS: RepoPair[] = [{ hubRepo: "niihhhall/acme-app", clientRepo: "acme/acme-app" }];
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

describe("commit link mapping (T21, R25)", () => {
  it("maps a commit of a listed hub repo to the client repo", () => {
    expect(clientCommitUrl(`https://github.com/niihhhall/acme-app/commit/${SHA}`, PAIRS)).toBe(
      `https://github.com/acme/acme-app/commit/${SHA}`,
    );
    expect(
      clientCommitUrl(
        `https://github.com/NIIHHHALL/Acme-App/commit/${SHA.toUpperCase()}#diff`,
        PAIRS,
      ),
    ).toBe(`https://github.com/acme/acme-app/commit/${SHA}`);
  });

  it("never maps PR links, other repos or other sites", () => {
    expect(clientCommitUrl("https://github.com/niihhhall/acme-app/pull/12", PAIRS)).toBeNull();
    expect(
      clientCommitUrl(`https://github.com/niihhhall/beta-app/commit/${SHA}`, PAIRS),
    ).toBeNull();
    expect(
      clientCommitUrl(`https://gitlab.com/niihhhall/acme-app/commit/${SHA}`, PAIRS),
    ).toBeNull();
  });

  it("adds each link once and skips ones the copy already has", () => {
    const hub = [
      { url: `https://github.com/niihhhall/acme-app/commit/${SHA}`, title: "Fix login" },
      { url: `https://github.com/niihhhall/acme-app/commit/${SHA}/`, title: "same" },
      { url: "https://github.com/niihhhall/acme-app/pull/3", title: "PR" },
    ];
    expect(commitLinksToAdd(hub, [], PAIRS)).toEqual([
      { url: `https://github.com/acme/acme-app/commit/${SHA}`, title: "Fix login" },
    ]);
    expect(
      commitLinksToAdd(hub, [`https://github.com/acme/acme-app/commit/${SHA}`], PAIRS),
    ).toEqual([]);
  });
});

describe("commit links in the issue sync out (T21)", () => {
  const GUARDRAILS: Guardrails = {
    maxWritesPerJob: 50,
    maxWritesPerHourPerWorkspace: 500,
    testMaxIssuesPerRun: 5,
    internalLabel: "internal",
    internalCommentPrefix: "[internal]",
  };
  const ctx = (): ClientContext => ({
    states: [{ id: "s-todo", name: "Todo", type: "unstarted", position: 1 }],
    labels: [],
    usesEstimates: false,
    members: [],
  });
  const hubIssue: HubIssue = {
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
  };

  async function setup(pairs: RepoPair[] | undefined) {
    const store: StorePort = createMemoryStore();
    const linear: FakeLinear = fakeLinear({
      markeye: {
        projects: [],
        issues: {},
        teams: [],
        fullIssues: { "hub-i1": hubIssue },
        links: {
          "hub-i1": [
            { url: `https://github.com/niihhhall/acme-app/commit/${SHA}`, title: "Fix login" },
            { url: "https://github.com/niihhhall/acme-app/pull/3", title: "PR" },
          ],
        },
      },
      acme: { projects: [], issues: {}, teams: [], contexts: { "t-acme": ctx() }, links: {} },
    });
    const workspaces: WorkspaceConfig[] = TEST_WORKSPACES.map((w) =>
      w.slug === "acme" && pairs ? { ...w, github: pairs } : w,
    );
    const registry = createRegistry(workspaces, {
      ID_M: "a",
      SECRET_M: "b",
      HOOK_M: "c",
      ID_A: "d",
      SECRET_A: "e",
      HOOK_A: "f",
    });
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
    const link: Link = await store.updateLink(created.id, {
      status: "active",
      confirmedBy: "operator",
    });
    const deps: SyncDeps = {
      registry,
      ports: linear,
      store,
      guardrails: GUARDRAILS,
      log: recordingLog(),
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    };
    return { linear, link, deps };
  }

  it("adds the client commit link to a new copy, and not again on the next sync", async () => {
    const { linear, link, deps } = await setup(PAIRS);
    expect(await syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps)).toMatchObject({
      outcome: "created",
      writes: 2,
    });
    const added = linear.writes.filter((w) => w.kind === "createIssueLink");
    expect(added).toHaveLength(1);
    expect(added[0]?.kind === "createIssueLink" && added[0].input.url).toBe(
      `https://github.com/acme/acme-app/commit/${SHA}`,
    );
    linear.writes.length = 0;
    expect(await syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps)).toMatchObject({
      outcome: "unchanged",
    });
    expect(linear.writes).toEqual([]);
  });

  it("reads no links when the client has no repos listed", async () => {
    const { linear, link, deps } = await setup(undefined);
    await syncIssueOut({ linkId: link.id, hubIssueId: "hub-i1" }, deps);
    expect(linear.writes.map((w) => w.kind)).toEqual(["createIssue"]);
  });
});
