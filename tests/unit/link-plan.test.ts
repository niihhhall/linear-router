import { describe, expect, it } from "vitest";
import { GuardrailError } from "../../src/domain/errors.js";
import {
  buildMatchPlan,
  clientSlugFromLabels,
  hasLabel,
  normalizeTitle,
  type PlanIssue,
} from "../../src/domain/link-plan.js";

const issue = (
  identifier: string,
  title: string,
  stateType = "unstarted",
  labelNames: string[] = [],
): PlanIssue => ({
  id: `id-${identifier}`,
  identifier,
  title,
  stateType,
  labelNames,
});

const OPTS = { internalLabel: "internal" };

describe("normalizeTitle", () => {
  it("ignores case, outer spaces and repeated spaces", () => {
    expect(normalizeTitle("  Fix   the Login  ")).toBe("fix the login");
    expect(normalizeTitle("FIX THE LOGIN")).toBe(normalizeTitle("fix the login"));
    expect(normalizeTitle("Fix\tthe\nlogin")).toBe("fix the login");
  });
});

describe("clientSlugFromLabels (R5, R7)", () => {
  it("finds the client slug in a client:<slug> label", () => {
    expect(clientSlugFromLabels(["design", "client:especia"])).toBe("especia");
    expect(clientSlugFromLabels(["Client:Especia"])).toBe("especia");
  });

  it("returns null when there is no client label", () => {
    expect(clientSlugFromLabels(["design", "internal"])).toBeNull();
    expect(clientSlugFromLabels([])).toBeNull();
  });

  it("refuses two different client labels on one project (one client per link)", () => {
    expect(() => clientSlugFromLabels(["client:acme", "client:beta"])).toThrow(GuardrailError);
  });

  it("allows the same client label twice", () => {
    expect(clientSlugFromLabels(["client:acme", "Client:acme"])).toBe("acme");
  });

  it("refuses a client label with a bad slug", () => {
    expect(() => clientSlugFromLabels(["client:Not A Slug!"])).toThrow(GuardrailError);
  });
});

describe("hasLabel", () => {
  it("matches the label name without caring about case", () => {
    expect(hasLabel(["Internal"], "internal")).toBe(true);
    expect(hasLabel(["internal-notes"], "internal")).toBe(false);
  });
});

describe("buildMatchPlan (R28, operator choice A)", () => {
  it("matches open issues by normalized title and lists the rest", () => {
    const hub = [issue("MRK-1", "Test A"), issue("MRK-2", "Test B"), issue("MRK-3", "Test C")];
    const client = [issue("ESP-1", "  test a "), issue("ESP-2", "Test D")];
    const plan = buildMatchPlan(hub, client, OPTS);
    expect(plan.matched.map((m) => [m.hub.identifier, m.client.identifier])).toEqual([
      ["MRK-1", "ESP-1"],
    ]);
    expect(plan.hubOnly.map((i) => i.identifier)).toEqual(["MRK-2", "MRK-3"]);
    expect(plan.clientOnly.map((i) => i.identifier)).toEqual(["ESP-2"]);
    expect(plan.duplicateTitles).toEqual([]);
  });

  it("never matches a title used more than once on either side", () => {
    const hub = [issue("MRK-1", "Same"), issue("MRK-2", "Same"), issue("MRK-3", "Once")];
    const client = [issue("ESP-1", "same"), issue("ESP-2", "Once"), issue("ESP-3", "Once")];
    const plan = buildMatchPlan(hub, client, OPTS);
    expect(plan.matched).toEqual([]);
    expect(plan.hubOnly).toEqual([]);
    expect(plan.clientOnly).toEqual([]);
    expect(
      plan.duplicateTitles.map((d) => [
        d.title,
        d.hub.map((i) => i.identifier),
        d.client.map((i) => i.identifier),
      ]),
    ).toEqual([
      ["once", ["MRK-3"], ["ESP-2", "ESP-3"]],
      ["same", ["MRK-1", "MRK-2"], ["ESP-1"]],
    ]);
  });

  it("skips closed and internal issues and counts them (R10)", () => {
    const hub = [
      issue("MRK-1", "Done one", "completed"),
      issue("MRK-2", "Dropped", "canceled"),
      issue("MRK-3", "Secret", "started", ["Internal"]),
      issue("MRK-4", "Open"),
    ];
    const client = [issue("ESP-1", "Done one", "completed"), issue("ESP-2", "Open")];
    const plan = buildMatchPlan(hub, client, OPTS);
    expect(plan.matched.map((m) => m.hub.identifier)).toEqual(["MRK-4"]);
    expect(plan.hubOnly).toEqual([]);
    expect(plan.skipped).toEqual({
      hubClosed: 2,
      hubInternal: 1,
      clientClosed: 1,
      clientInternal: 0,
    });
  });

  it("never lists an internal issue as hub only, so it is never copied (R10)", () => {
    const plan = buildMatchPlan([issue("MRK-1", "Private", "started", ["internal"])], [], OPTS);
    expect(plan.hubOnly).toEqual([]);
  });

  it("sorts by issue number, so the plan reads the same every time", () => {
    const hub = [issue("MRK-10", "Ten"), issue("MRK-2", "Two"), issue("MRK-1", "One")];
    expect(buildMatchPlan(hub, [], OPTS).hubOnly.map((i) => i.identifier)).toEqual([
      "MRK-1",
      "MRK-2",
      "MRK-10",
    ]);
  });

  it("gives the same hash for the same plan, in any input order", () => {
    const hub = [issue("MRK-1", "A"), issue("MRK-2", "B")];
    const client = [issue("ESP-1", "A")];
    const a = buildMatchPlan(hub, client, OPTS).hash;
    const b = buildMatchPlan([...hub].reverse(), client, OPTS).hash;
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
  });

  it("gives a new hash when the plan changes", () => {
    const hub = [issue("MRK-1", "A"), issue("MRK-2", "B")];
    const before = buildMatchPlan(hub, [issue("ESP-1", "A")], OPTS).hash;
    const after = buildMatchPlan(hub, [issue("ESP-1", "A"), issue("ESP-2", "B")], OPTS).hash;
    const empty = buildMatchPlan([], [], OPTS).hash;
    expect(after).not.toBe(before);
    expect(empty).not.toBe(before);
  });

  it("works for two empty projects (the Especia case today)", () => {
    const plan = buildMatchPlan([], [], OPTS);
    expect(plan).toMatchObject({ matched: [], hubOnly: [], clientOnly: [], duplicateTitles: [] });
  });
});
