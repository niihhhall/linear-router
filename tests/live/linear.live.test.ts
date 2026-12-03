/**
 * Live check against real Linear. Read-only. Never runs in CI (tech rule 10). Run: `pnpm test:live`.
 */

import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/services/config.js";
import { createLinearPorts } from "../../src/services/linear.js";

const { registry } = loadConfig();
const ports = createLinearPorts(registry);

describe("live: Linear viewer per workspace", () => {
  for (const workspace of registry.list()) {
    it(`${workspace.slug}: the app token works and the router acts as the app`, async () => {
      const viewer = await ports.forWorkspace(workspace.slug).viewer();
      expect(viewer.userId).not.toBe("");
      expect(viewer.organizationId).not.toBe("");
      // The router must never act as the operator (MARKEYE-197).
      expect(viewer.isApp).toBe(true);
      // Print names only, never ids, secrets or tokens.
      console.log(
        `${workspace.slug}: ${viewer.organizationName} (${viewer.urlKey}), acts as ${viewer.userName}, app ${viewer.isApp}`,
      );
    });
  }

  for (const workspace of registry.list()) {
    it(`${workspace.slug}: the app can list teams and read projects (read only)`, async () => {
      const port = ports.forWorkspace(workspace.slug);
      const teams = await port.listTeams();
      expect(teams.length).toBeGreaterThan(0);
      expect(await port.getProject("00000000-0000-4000-8000-000000000000")).toBeNull();
      console.log(
        `${workspace.slug}: ${teams.length} team(s): ${teams.map((t) => t.key).join(", ")}`,
      );
      const first = teams[0];
      if (first) {
        const ctx = await port.getTeamContext(first.id);
        expect(ctx.states.some((s) => s.type === "canceled")).toBe(true);
        expect(await port.getIssue("00000000-0000-4000-8000-000000000000")).toBeNull();
        expect(await port.getComment("00000000-0000-4000-8000-000000000000")).toBeNull();
        console.log(
          `${workspace.slug}/${first.key}: ${ctx.states.length} states, ${ctx.labels.length} labels, ${ctx.members.length} members, estimates ${ctx.usesEstimates}`,
        );
      }
    });
  }

  it("each workspace opens a different organization", async () => {
    const ids = await Promise.all(
      registry.list().map(async (w) => (await ports.forWorkspace(w.slug).viewer()).organizationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
