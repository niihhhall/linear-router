import { describe, expect, it } from "vitest";
import { GuardrailError } from "../../src/domain/errors.js";
import { caught, data, fetchRegistry, linearHarness } from "../support/linear-fetch.js";

const DETAILS_NODE = {
  id: "p1",
  name: "Router Test",
  description: "Summary",
  content: "Body",
  updatedAt: "2026-12-03T10:00:00.000Z",
  status: { id: "st1", name: "Planned", type: "planned" },
  labels: { nodes: [{ name: "client:acme" }] },
  projectMilestones: {
    nodes: [
      {
        id: "m1",
        name: "Beta",
        description: null,
        targetDate: "2026-12-20",
        updatedAt: "2026-12-03T10:00:00.000Z",
      },
    ],
  },
};
const projectNode = (name: string) =>
  data({ projects: { nodes: [{ id: "p1", name, labels: { nodes: [] }, teams: { nodes: [] } }] } });

describe("Linear service: Phase 2 reads (T12, T22, T23)", () => {
  it("reads project details with status and milestones", async () => {
    const h = linearHarness([data({ projects: { nodes: [DETAILS_NODE] } })]);
    expect(await h.ports.forWorkspace("markeye").getProjectDetails("p1")).toEqual({
      id: "p1",
      name: "Router Test",
      labelNames: ["client:acme"],
      description: "Summary",
      content: "Body",
      status: { id: "st1", name: "Planned", type: "planned" },
      updatedAt: "2026-12-03T10:00:00.000Z",
      milestones: [
        {
          id: "m1",
          name: "Beta",
          description: null,
          targetDate: "2026-12-20",
          updatedAt: "2026-12-03T10:00:00.000Z",
        },
      ],
    });
  });

  it("reads a document and its project, or null", async () => {
    const h = linearHarness([
      data({
        documents: {
          nodes: [
            {
              id: "d1",
              title: "Plan",
              content: "Text",
              updatedAt: "2026-12-03T10:00:00.000Z",
              archivedAt: null,
              trashed: null,
              project: { id: "p1" },
            },
          ],
        },
      }),
      data({ documents: { nodes: [] } }),
    ]);
    const port = h.ports.forWorkspace("acme");
    expect(await port.getDocument("d1")).toMatchObject({
      id: "d1",
      projectId: "p1",
      trashed: false,
    });
    expect(await port.getDocument("gone")).toBeNull();
  });

  it("reads team cycles and whether cycles are on", async () => {
    const h = linearHarness([
      data({
        teams: { nodes: [{ cyclesEnabled: true }] },
        cycles: {
          nodes: [
            {
              id: "c1",
              name: null,
              number: 4,
              startsAt: "2026-12-01T00:00:00.000Z",
              endsAt: "2026-12-15T00:00:00.000Z",
            },
          ],
        },
      }),
    ]);
    expect(await h.ports.forWorkspace("acme").listTeamCycles("t1")).toEqual({
      cyclesEnabled: true,
      cycles: [
        {
          id: "c1",
          name: null,
          number: 4,
          startsAt: "2026-12-01T00:00:00.000Z",
          endsAt: "2026-12-15T00:00:00.000Z",
        },
      ],
    });
  });
});

describe("Linear service: Phase 2 writes follow the test mode hub rule (R19)", () => {
  const testMode = () => fetchRegistry({ ROUTER_TEST_MODE: "1" });

  it("blocks a hub project update outside Router Test", async () => {
    const h = linearHarness([projectNode("Other")], testMode());
    expect(
      await caught(h.ports.forWorkspace("markeye").updateProject("p1", { description: "x" })),
    ).toBeInstanceOf(GuardrailError);
    expect(h.calls.some((c) => c.query.includes("projectUpdate("))).toBe(false);
  });

  it("allows a hub milestone in Router Test", async () => {
    const h = linearHarness(
      [
        projectNode("Router Test"),
        data({ projectMilestoneCreate: { success: true, projectMilestone: { id: "m9" } } }),
      ],
      testMode(),
    );
    expect(
      await h.ports
        .forWorkspace("markeye")
        .createMilestone({ projectId: "p1", name: "Beta", description: null, targetDate: null }),
    ).toEqual({ id: "m9" });
  });

  it("checks a hub document update against the document's project", async () => {
    const h = linearHarness(
      [
        data({
          documents: {
            nodes: [
              {
                id: "d1",
                title: "Plan",
                content: null,
                updatedAt: "2026-12-03T10:00:00.000Z",
                archivedAt: null,
                trashed: null,
                project: { id: "p1" },
              },
            ],
          },
        }),
        projectNode("Other"),
      ],
      testMode(),
    );
    expect(
      await caught(h.ports.forWorkspace("markeye").updateDocument("d1", { title: "x" })),
    ).toBeInstanceOf(GuardrailError);
    expect(h.calls.some((c) => c.query.includes("documentUpdate("))).toBe(false);
  });

  it("writes to a test client with no extra read", async () => {
    const h = linearHarness(
      [data({ documentCreate: { success: true, document: { id: "d2" } } })],
      testMode(),
    );
    expect(
      await h.ports
        .forWorkspace("acme")
        .createDocument({ projectId: "p1", title: "T", content: "C" }),
    ).toEqual({ id: "d2" });
    expect(h.calls).toHaveLength(1);
  });
});
