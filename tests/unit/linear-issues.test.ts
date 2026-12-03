import { describe, expect, it } from "vitest";
import { GuardrailError, LinearError } from "../../src/domain/errors.js";
import { caught, data, fetchRegistry, linearHarness, status } from "../support/linear-fetch.js";

const ISSUE_NODE = {
  id: "i1",
  identifier: "MRK-1",
  title: "Fix login",
  description: "Steps",
  priority: 2,
  estimate: 3,
  dueDate: "2026-12-20",
  updatedAt: "2026-12-03T10:00:00.000Z",
  archivedAt: null,
  trashed: null,
  state: { name: "In Progress", type: "started" },
  project: { id: "p1" },
  parent: null,
  assignee: { email: "dev@acme.test" },
  labels: { nodes: [{ name: "Bug" }] },
};

describe("Linear service: issue reads", () => {
  it("gets one issue with the fields the mapping needs, archived included", async () => {
    const h = linearHarness([data({ issues: { nodes: [ISSUE_NODE] } })]);
    expect(await h.ports.forWorkspace("markeye").getIssue("i1")).toEqual({
      id: "i1",
      identifier: "MRK-1",
      title: "Fix login",
      description: "Steps",
      priority: 2,
      estimate: 3,
      dueDate: "2026-12-20",
      state: { name: "In Progress", type: "started" },
      labelNames: ["Bug"],
      assigneeEmail: "dev@acme.test",
      parentId: null,
      projectId: "p1",
      updatedAt: "2026-12-03T10:00:00.000Z",
      archivedAt: null,
      trashed: false,
    });
    expect(h.calls[0]?.query).toContain("includeArchived: true");
  });

  it("gives null for an issue that does not exist", async () => {
    const h = linearHarness([data({ issues: { nodes: [] } })]);
    expect(await h.ports.forWorkspace("markeye").getIssue("nope")).toBeNull();
  });

  it("reads the client team context: states, labels without groups, estimates, members", async () => {
    const h = linearHarness([
      data({
        teams: {
          nodes: [
            {
              issueEstimationType: "notUsed",
              states: { nodes: [{ id: "s1", name: "Todo", type: "unstarted", position: 1 }] },
            },
          ],
        },
      }),
      data({
        issueLabels: {
          nodes: [
            { id: "l1", name: "Bug", isGroup: false },
            { id: "g1", name: "Area", isGroup: true },
          ],
        },
      }),
      data({
        users: {
          nodes: [
            { id: "u1", email: "dev@acme.test", active: true },
            { id: "u2", email: "gone@acme.test", active: false },
          ],
        },
      }),
    ]);
    expect(await h.ports.forWorkspace("acme").getTeamContext("t1")).toEqual({
      states: [{ id: "s1", name: "Todo", type: "unstarted", position: 1 }],
      labels: [{ id: "l1", name: "Bug" }],
      usesEstimates: false,
      members: [{ id: "u1", email: "dev@acme.test" }],
    });
  });

  it("gives MappingError when the team is not found", async () => {
    const h = linearHarness([data({ teams: { nodes: [] } })]);
    const err = await caught(h.ports.forWorkspace("acme").getTeamContext("t-x"));
    expect(err.name).toBe("MappingError");
  });
});

describe("Linear service: issue writes", () => {
  const write = {
    teamId: "t1",
    projectId: "p9",
    title: "Fix login",
    description: null,
    priority: 2,
    dueDate: null,
    stateId: "s1",
    labelIds: ["l1"],
    assigneeId: null,
    parentId: null,
  };

  it("creates an issue with only the given fields", async () => {
    const h = linearHarness([
      data({ issueCreate: { success: true, issue: { id: "c1", identifier: "ACM-1" } } }),
    ]);
    expect(await h.ports.forWorkspace("acme").createIssue(write)).toEqual({
      id: "c1",
      identifier: "ACM-1",
    });
    expect(h.calls[0]?.variables).toEqual({ input: write });
  });

  it("updates an issue", async () => {
    const h = linearHarness([data({ issueUpdate: { success: true } })]);
    await h.ports.forWorkspace("acme").updateIssue("c1", { stateId: "s-cancel" });
    expect(h.calls[0]?.variables).toEqual({ id: "c1", input: { stateId: "s-cancel" } });
  });

  it("creates a label and a comment", async () => {
    const h = linearHarness([
      data({ issueLabelCreate: { success: true, issueLabel: { id: "l9", name: "Frontend" } } }),
      data({ commentCreate: { success: true, comment: { id: "k1" } } }),
    ]);
    const port = h.ports.forWorkspace("acme");
    expect(await port.createIssueLabel({ teamId: "t1", name: "Frontend" })).toEqual({
      id: "l9",
      name: "Frontend",
    });
    expect(await port.createComment({ issueId: "c1", body: "Note" })).toEqual({ id: "k1" });
    expect(h.calls[1]?.variables).toEqual({ input: { issueId: "c1", body: "Note" } });
  });

  describe("test mode hub rule (R19): hub writes only inside Router Test", () => {
    const testMode = () => fetchRegistry({ ROUTER_TEST_MODE: "1" });
    const project = (name: string, id = "p1") =>
      data({ projects: { nodes: [{ id, name, labels: { nodes: [] }, teams: { nodes: [] } }] } });
    const issue = (projectId: string | null) =>
      data({
        issues: { nodes: [{ ...ISSUE_NODE, project: projectId ? { id: projectId } : null }] },
      });

    it("blocks a hub label before any request", async () => {
      const h = linearHarness([], testMode());
      const err = await caught(
        h.ports.forWorkspace("markeye").createIssueLabel({ teamId: "t", name: "n" }),
      );
      expect(err).toBeInstanceOf(GuardrailError);
      expect(h.calls).toHaveLength(0);
    });

    it("blocks a hub issue create in another project after reading its name", async () => {
      const h = linearHarness([project("Other", "p9")], testMode());
      expect(await caught(h.ports.forWorkspace("markeye").createIssue(write))).toBeInstanceOf(
        GuardrailError,
      );
      expect(h.calls).toHaveLength(1);
    });

    it("blocks a hub issue update outside Router Test and sends no update", async () => {
      const h = linearHarness([issue("p1"), project("Other")], testMode());
      expect(
        await caught(h.ports.forWorkspace("markeye").updateIssue("x", { title: "t" })),
      ).toBeInstanceOf(GuardrailError);
      expect(h.calls.some((c) => c.query.includes("issueUpdate"))).toBe(false);
    });

    it("blocks a hub issue without a project", async () => {
      const h = linearHarness([issue(null)], testMode());
      expect(
        await caught(h.ports.forWorkspace("markeye").updateIssue("x", { title: "t" })),
      ).toBeInstanceOf(GuardrailError);
    });

    it("blocks moving a hub issue out of Router Test", async () => {
      const h = linearHarness(
        [issue("p1"), project("Router Test"), project("Other", "p2")],
        testMode(),
      );
      expect(
        await caught(h.ports.forWorkspace("markeye").updateIssue("x", { projectId: "p2" })),
      ).toBeInstanceOf(GuardrailError);
      expect(h.calls.some((c) => c.query.includes("issueUpdate"))).toBe(false);
    });

    it("sends a hub comment on an issue in Router Test", async () => {
      const h = linearHarness(
        [
          issue("p1"),
          project("Router Test"),
          data({ commentCreate: { success: true, comment: { id: "k1" } } }),
        ],
        testMode(),
      );
      expect(
        await h.ports.forWorkspace("markeye").createComment({ issueId: "x", body: "b" }),
      ).toEqual({ id: "k1" });
      expect(h.calls).toHaveLength(3);
    });

    it("makes no extra read for a test client or with test mode off", async () => {
      const created = () =>
        data({ issueCreate: { success: true, issue: { id: "c1", identifier: "ACM-1" } } });
      const client = linearHarness([created()], testMode());
      await client.ports.forWorkspace("acme").createIssue(write);
      expect(client.calls).toHaveLength(1);
      const off = linearHarness([created()]);
      await off.ports.forWorkspace("markeye").createIssue(write);
      expect(off.calls).toHaveLength(1);
    });
  });

  it("never repeats an issue write after a server error", async () => {
    const h = linearHarness([
      status(502),
      data({ issueCreate: { success: true, issue: { id: "c1", identifier: "ACM-1" } } }),
    ]);
    expect(await caught(h.ports.forWorkspace("acme").createIssue(write))).toBeInstanceOf(
      LinearError,
    );
    expect(h.calls).toHaveLength(1);
  });

  it("gives LinearError when Linear says a write did not succeed", async () => {
    const h = linearHarness([data({ issueUpdate: { success: false } })]);
    expect(
      await caught(h.ports.forWorkspace("acme").updateIssue("c1", { title: "x" })),
    ).toBeInstanceOf(LinearError);
  });
});
