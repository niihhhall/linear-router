/** In-memory Linear for action tests: projects, issues and teams per workspace, and a write log. */

import type {
  LinearIssueSummary,
  LinearPort,
  LinearPorts,
  LinearProject,
  LinearTeam,
} from "../../src/adapters/linear-port.js";

export interface FakeWorkspace {
  projects: LinearProject[];
  issues: Record<string, LinearIssueSummary[]>;
  teams: LinearTeam[];
}

export interface FakeWrite {
  slug: string;
  kind: "createProject";
  input: { name: string; teamId: string };
}

export function fakeLinear(
  world: Record<string, FakeWorkspace>,
): LinearPorts & { writes: FakeWrite[] } {
  const writes: FakeWrite[] = [];
  let created = 0;
  const port = (slug: string): LinearPort => {
    const ws = world[slug];
    if (!ws) throw new Error(`test: no fake workspace ${slug}`);
    return {
      viewer: async () => ({
        userId: `app-${slug}`,
        userName: "Workspace Router",
        isApp: true,
        organizationId: `org-${slug}`,
        organizationName: slug,
        urlKey: slug,
      }),
      getProject: async (id) => structuredClone(ws.projects.find((p) => p.id === id) ?? null),
      findProjectsByName: async (name) =>
        structuredClone(ws.projects.filter((p) => p.name === name)),
      listProjectIssues: async (id) => structuredClone(ws.issues[id] ?? []),
      listTeams: async () => structuredClone(ws.teams),
      createProject: async (input) => {
        writes.push({ slug, kind: "createProject", input: { ...input } });
        created += 1;
        const team = ws.teams.find((t) => t.id === input.teamId);
        const project: LinearProject = {
          id: `${slug}-created-${created}`,
          name: input.name,
          labelNames: [],
          teams: team ? [{ id: team.id, key: team.key }] : [],
        };
        ws.projects.push(project);
        ws.issues[project.id] = [];
        return structuredClone(project);
      },
    };
  };
  return { writes, forWorkspace: port };
}

export const issue = (
  identifier: string,
  title: string,
  stateType = "unstarted",
  labelNames: string[] = [],
): LinearIssueSummary => ({
  id: `id-${identifier}`,
  identifier,
  title,
  stateType,
  labelNames,
  updatedAt: "2026-12-03T10:00:00.000Z",
});
