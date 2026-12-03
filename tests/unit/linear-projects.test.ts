import { describe, expect, it } from "vitest";
import { GuardrailError, LinearError } from "../../src/domain/errors.js";
import { caught, data, fetchRegistry, linearHarness, status } from "../support/linear-fetch.js";

const PROJECT_NODE = {
  id: "p1",
  name: "Especia Build Updates",
  labels: { nodes: [{ name: "client:especia" }] },
  teams: { nodes: [{ id: "t1", key: "ESP" }] },
};

const PROJECT = {
  id: "p1",
  name: "Especia Build Updates",
  labelNames: ["client:especia"],
  teams: [{ id: "t1", key: "ESP" }],
};

const issueNode = (n: number) => ({
  id: `i${n}`,
  identifier: `ESP-${n}`,
  title: `Issue ${n}`,
  updatedAt: "2026-12-03T10:00:00.000Z",
  state: { type: "unstarted" },
  labels: { nodes: n === 1 ? [{ name: "internal" }] : [] },
});

describe("Linear service: projects, issues and teams (reads)", () => {
  it("gets one project by id, or null when it does not exist", async () => {
    const h = linearHarness([
      data({ projects: { nodes: [PROJECT_NODE] } }),
      data({ projects: { nodes: [] } }),
    ]);
    const port = h.ports.forWorkspace("markeye");
    expect(await port.getProject("p1")).toEqual(PROJECT);
    expect(await port.getProject("missing")).toBeNull();
    expect(h.calls[0]?.variables).toEqual({ id: "p1" });
  });

  it("finds projects by exact name", async () => {
    const h = linearHarness([data({ projects: { nodes: [PROJECT_NODE] } })]);
    expect(
      await h.ports.forWorkspace("markeye").findProjectsByName("Especia Build Updates"),
    ).toEqual([PROJECT]);
    expect(h.calls[0]?.variables).toEqual({ name: "Especia Build Updates" });
  });

  it("lists every issue of a project across pages", async () => {
    const h = linearHarness([
      data({
        projects: {
          nodes: [
            {
              issues: {
                nodes: [issueNode(1), issueNode(2)],
                pageInfo: { hasNextPage: true, endCursor: "c1" },
              },
            },
          ],
        },
      }),
      data({
        projects: {
          nodes: [
            {
              issues: { nodes: [issueNode(3)], pageInfo: { hasNextPage: false, endCursor: null } },
            },
          ],
        },
      }),
    ]);
    const issues = await h.ports.forWorkspace("acme").listProjectIssues("p1");
    expect(issues.map((i) => i.identifier)).toEqual(["ESP-1", "ESP-2", "ESP-3"]);
    expect(issues[0]).toEqual({
      id: "i1",
      identifier: "ESP-1",
      title: "Issue 1",
      stateType: "unstarted",
      labelNames: ["internal"],
      updatedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(h.calls.map((c) => c.variables.after)).toEqual([null, "c1"]);
  });

  it("refuses a project with more issues than the cap, so nothing big runs by mistake", async () => {
    const page = (cursor: string) =>
      data({
        projects: {
          nodes: [
            {
              issues: {
                nodes: [issueNode(1), issueNode(2)],
                pageInfo: { hasNextPage: true, endCursor: cursor },
              },
            },
          ],
        },
      });
    const h = linearHarness([page("a"), page("b"), page("c")]);
    const err = await caught(
      h.ports.forWorkspace("acme").listProjectIssues("p1", { maxIssues: 3 }),
    );
    expect(err).toBeInstanceOf(GuardrailError);
  });

  it("gives an empty list for a project that does not exist", async () => {
    const h = linearHarness([data({ projects: { nodes: [] } })]);
    expect(await h.ports.forWorkspace("acme").listProjectIssues("missing")).toEqual([]);
  });

  it("lists teams", async () => {
    const h = linearHarness([
      data({ teams: { nodes: [{ id: "t1", key: "ESP", name: "Especia" }] } }),
    ]);
    expect(await h.ports.forWorkspace("acme").listTeams()).toEqual([
      { id: "t1", key: "ESP", name: "Especia" },
    ]);
  });

  it("gives LinearError on a reply it cannot read", async () => {
    const h = linearHarness([data({ projects: { nodes: [{ id: 5 }] } })]);
    expect(await caught(h.ports.forWorkspace("acme").getProject("p1"))).toBeInstanceOf(LinearError);
  });
});

describe("Linear service: createProject (the first write)", () => {
  // A Response body can be read once, so each use gets a new one.
  const created = () =>
    data({ projectCreate: { success: true, project: { ...PROJECT_NODE, labels: { nodes: [] } } } });

  it("creates a project in the given team", async () => {
    const h = linearHarness([created()]);
    const project = await h.ports
      .forWorkspace("acme")
      .createProject({ name: "Especia Build Updates", teamId: "t1" });
    expect(project.id).toBe("p1");
    expect(h.calls[0]?.query).toContain("projectCreate");
    expect(h.calls[0]?.variables).toEqual({ name: "Especia Build Updates", teamIds: ["t1"] });
  });

  it("is blocked in test mode for a workspace without test: true, before any request (R19)", async () => {
    const h = linearHarness([created()], fetchRegistry({ ROUTER_TEST_MODE: "1" }));
    const err = await caught(
      h.ports.forWorkspace("markeye").createProject({ name: "x", teamId: "t" }),
    );
    expect(err).toBeInstanceOf(GuardrailError);
    expect(h.calls).toHaveLength(0);
  });

  it("is allowed in test mode for a test workspace", async () => {
    const h = linearHarness([created()], fetchRegistry({ ROUTER_TEST_MODE: "1" }));
    await h.ports.forWorkspace("acme").createProject({ name: "x", teamId: "t1" });
    expect(h.calls).toHaveLength(1);
  });

  it("never repeats a write after a network or server error, so no project is made twice", async () => {
    for (const reply of [new TypeError("fetch failed"), status(502)]) {
      const h = linearHarness([reply, created()]);
      const err = await caught(
        h.ports.forWorkspace("acme").createProject({ name: "x", teamId: "t1" }),
      );
      expect(err).toBeInstanceOf(LinearError);
      expect(h.calls).toHaveLength(1);
    }
  });

  it("still waits and repeats a write after a rate limit, because Linear did not run it", async () => {
    const limited = new Response(
      JSON.stringify({
        errors: [{ message: "x", extensions: { type: "ratelimited", code: "RATELIMITED" } }],
      }),
      { status: 429, headers: { "Retry-After": "1" } },
    );
    const h = linearHarness([limited, created()]);
    await h.ports.forWorkspace("acme").createProject({ name: "x", teamId: "t1" });
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps).toEqual([1000]);
  });

  it("gives LinearError when Linear says it did not succeed", async () => {
    const h = linearHarness([data({ projectCreate: { success: false, project: null } })]);
    expect(
      await caught(h.ports.forWorkspace("acme").createProject({ name: "x", teamId: "t1" })),
    ).toBeInstanceOf(LinearError);
  });
});
