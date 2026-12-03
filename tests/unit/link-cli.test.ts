import { describe, expect, it } from "vitest";
import { formatPlan, parseLinkArgs } from "../../scripts/router-link.js";
import { dryRunPlan, type LinkDeps, resolveProjectId } from "../../src/actions/link.js";
import { GuardrailError } from "../../src/domain/errors.js";
import { buildMatchPlan } from "../../src/domain/link-plan.js";
import { fakeLinear, issue } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};

function deps(): Omit<LinkDeps, "store"> & { linear: ReturnType<typeof fakeLinear> } {
  const linear = fakeLinear({
    markeye: {
      teams: [],
      projects: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Especia Build Updates",
          labelNames: [],
          teams: [],
        },
        { id: "hub-dupe-1", name: "Same name", labelNames: [], teams: [] },
        { id: "hub-dupe-2", name: "Same name", labelNames: [], teams: [] },
      ],
      issues: {
        "11111111-1111-4111-8111-111111111111": [
          issue("MRK-1", "Test A"),
          issue("MRK-2", "Test B"),
        ],
      },
    },
    acme: {
      teams: [{ id: "t-acme", key: "ACM", name: "Acme" }],
      projects: [
        {
          id: "acme-p1",
          name: "Especia - Build Updates",
          labelNames: [],
          teams: [{ id: "t-acme", key: "ACM" }],
        },
      ],
      issues: { "acme-p1": [issue("ACM-1", "test a")] },
    },
  });
  return {
    registry: testRegistry(),
    ports: linear,
    guardrails: GUARDRAILS,
    log: recordingLog(),
    linear,
  };
}

describe("resolveProjectId", () => {
  it("takes an id as it is and finds a name when it is the only match", async () => {
    const d = deps();
    const hub = d.ports.forWorkspace("markeye");
    expect(await resolveProjectId(hub, "11111111-1111-4111-8111-111111111111")).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(await resolveProjectId(hub, "Especia Build Updates")).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
  });

  it("refuses a name with no match or more than one match", async () => {
    const hub = deps().ports.forWorkspace("markeye");
    await expect(resolveProjectId(hub, "Nothing")).rejects.toBeInstanceOf(GuardrailError);
    await expect(resolveProjectId(hub, "Same name")).rejects.toThrow(/2 projects/);
  });
});

describe("dryRunPlan", () => {
  it("builds the plan without a database and without writes", async () => {
    const d = deps();
    const result = await dryRunPlan(
      {
        hubProjectId: "11111111-1111-4111-8111-111111111111",
        clientSlug: "acme",
        clientProjectId: "acme-p1",
      },
      d,
    );
    expect(result.mode).toBe("existing_project");
    expect(result.plan.matched).toHaveLength(1);
    expect(result.plan.hubOnly.map((i) => i.identifier)).toEqual(["MRK-2"]);
    expect(d.linear.writes).toEqual([]);
  });
});

describe("parseLinkArgs", () => {
  it("reads propose, preview, confirm and the dry run", () => {
    expect(
      parseLinkArgs(["propose", "--hub", "Especia Build Updates", "--client", "especia"]),
    ).toEqual({
      command: "propose",
      hub: "Especia Build Updates",
      client: "especia",
    });
    expect(
      parseLinkArgs([
        "preview",
        "--dry-run",
        "--hub",
        "h",
        "--client",
        "c",
        "--client-project",
        "p",
        "--team",
        "ESP",
      ]),
    ).toEqual({
      command: "dry-run",
      hub: "h",
      client: "c",
      clientProject: "p",
      team: "ESP",
    });
    expect(parseLinkArgs(["preview", "abc"])).toEqual({ command: "preview", linkId: "abc" });
    expect(parseLinkArgs(["confirm", "abc", "--plan", "0123456789ab"])).toEqual({
      command: "confirm",
      linkId: "abc",
      planHash: "0123456789ab",
    });
  });

  it("refuses a missing or unknown part with a usage message", () => {
    expect(() => parseLinkArgs([])).toThrow(/usage/i);
    expect(() => parseLinkArgs(["propose", "--hub", "h"])).toThrow(/--client/);
    expect(() => parseLinkArgs(["confirm", "abc"])).toThrow(/--plan/);
    expect(() => parseLinkArgs(["delete", "abc"])).toThrow(/usage/i);
  });
});

describe("formatPlan", () => {
  it("shows every list with ids and titles, and the confirm line", () => {
    const plan = buildMatchPlan(
      [issue("MRK-1", "Test A"), issue("MRK-2", "Test B"), issue("MRK-3", "Test C")],
      [issue("ESP-1", "Test A"), issue("ESP-2", "Test D")],
      { internalLabel: "internal" },
    );
    const text = formatPlan({
      mode: "existing_project",
      hubProjectName: "Especia Build Updates",
      clientProjectName: "Especia - Build Updates",
      clientSlug: "especia",
      clientTeamKey: "ESP",
      plan,
      linkId: "link-1",
    });
    expect(text).toContain("Matched pairs (joined, nothing changed): 1");
    expect(text).toContain("MRK-1 <-> ESP-1  Test A");
    expect(text).toContain("Hub only (copied to the client after you confirm): 2");
    expect(text).toContain("Client only (stay in the client project): 1");
    expect(text).toContain(`pnpm router:link confirm link-1 --plan ${plan.hash}`);
  });

  it("says a dry run stores and writes nothing", () => {
    const plan = buildMatchPlan([], [], { internalLabel: "internal" });
    const text = formatPlan({
      mode: "new_project",
      hubProjectName: "X",
      clientProjectName: null,
      clientSlug: "especia",
      clientTeamKey: "ESP",
      plan,
      linkId: null,
    });
    expect(text).toContain("Dry run: nothing was stored or written.");
    expect(text).toContain("a new project in team ESP");
  });
});
