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

  for (const workspace of registry.list()) {
    it(`${workspace.slug}: Phase 2 reads work (statuses, cycles, details, documents; read only)`, async () => {
      const port = ports.forWorkspace(workspace.slug);
      const statuses = await port.listProjectStatuses();
      expect(statuses.length).toBeGreaterThan(0);
      const team = (await port.listTeams())[0];
      if (team) {
        const cycles = await port.listTeamCycles(team.id);
        console.log(
          `${workspace.slug}/${team.key}: cycles on ${cycles.cyclesEnabled}, ${cycles.cycles.length} cycle(s)`,
        );
      }
      expect(await port.getProjectDetails("00000000-0000-4000-8000-000000000000")).toBeNull();
      expect(await port.getDocument("00000000-0000-4000-8000-000000000000")).toBeNull();
      console.log(`${workspace.slug}: ${statuses.length} project statuses`);
    });
  }

  it("markeye: a real issue and project read with team, cycle, status and milestones", async () => {
    const port = ports.forWorkspace("markeye");
    const project = (await port.findProjectsByName("Workspace Router"))[0];
    expect(project).toBeDefined();
    if (!project) return;
    const details = await port.getProjectDetails(project.id);
    expect(details?.status.type).toBeTruthy();
    expect(details && "targetDate" in details).toBe(true);
    const first = (await port.listProjectIssues(project.id))[0];
    if (first) {
      const issue = await port.getIssue(first.id);
      expect(issue?.teamId).toBeTruthy();
      expect(issue && "cycle" in issue).toBe(true);
      expect(Array.isArray(await port.listIssueLinks(first.id))).toBe(true);
      expect(await port.listIssueLinks("00000000-0000-4000-8000-000000000000")).toEqual([]);
      expect(Array.isArray(await port.listIssueRelations(first.id))).toBe(true);
      expect(Array.isArray(await port.listIssueComments(first.id))).toBe(true);
      expect(issue && "milestoneName" in issue).toBe(true);
      expect("milestoneName" in first).toBe(true);
      expect(await port.listIssueRelations("00000000-0000-4000-8000-000000000000")).toEqual([]);
    }
    console.log(
      `markeye: project status ${details?.status.type}, ${details?.milestones.length} milestone(s)`,
    );
  });

  it("markeye: project updates read by project and by id", async () => {
    const port = ports.forWorkspace("markeye");
    const project = (await port.findProjectsByName("Especia Build Updates"))[0];
    expect(project).toBeDefined();
    if (!project) return;
    const updates = await port.listProjectUpdates(project.id, 5);
    const first = updates[0];
    if (first) {
      const again = await port.getProjectUpdate(first.id);
      expect(again?.projectId).toBe(project.id);
      expect(again?.authorName).toBeTruthy();
    }
    expect(await port.getProjectUpdate("00000000-0000-4000-8000-000000000000")).toBeNull();
    console.log(`markeye: ${updates.length} project update(s) in Especia Build Updates`);
  });
  it("each workspace opens a different organization", async () => {
    const ids = await Promise.all(
      registry.list().map(async (w) => (await ports.forWorkspace(w.slug).viewer()).organizationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
