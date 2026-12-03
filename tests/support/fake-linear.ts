/** In-memory Linear for action tests: projects, issues, team details per workspace, and a write log. */

import type {
  IssueCreateInput,
  IssueUpdateInput,
  LinearComment,
  LinearIssueSummary,
  LinearPort,
  LinearPorts,
  LinearProject,
  LinearTeam,
} from "../../src/adapters/linear-port.js";
import { MappingError } from "../../src/domain/errors.js";
import type { ClientContext, HubIssue } from "../../src/domain/mapping.js";

export interface FakeWorkspace {
  projects: LinearProject[];
  /** Issue summaries per project id, for listing. */
  issues: Record<string, LinearIssueSummary[]>;
  teams: LinearTeam[];
  /** Full issues by id, for `getIssue`. */
  fullIssues?: Record<string, HubIssue>;
  /** Team details by team id, for `getTeamContext`. */
  contexts?: Record<string, ClientContext>;
  /** Comments by id, for `getComment`. */
  comments?: Record<string, LinearComment>;
}

export type FakeWrite =
  | { slug: string; kind: "createProject"; input: { name: string; teamId: string } }
  | { slug: string; kind: "createIssue"; input: IssueCreateInput; id: string }
  | { slug: string; kind: "updateIssue"; id: string; input: IssueUpdateInput }
  | { slug: string; kind: "createIssueLabel"; input: { teamId: string; name: string }; id: string }
  | { slug: string; kind: "createComment"; input: { issueId: string; body: string }; id: string }
  | { slug: string; kind: "updateComment"; id: string; body: string };

export interface FakeLinear extends LinearPorts {
  writes: FakeWrite[];
  /** Makes the next matching write throw, to test a stop half way. */
  failNext(kind: FakeWrite["kind"], error: Error): void;
}

export function fakeLinear(world: Record<string, FakeWorkspace>): FakeLinear {
  const writes: FakeWrite[] = [];
  const failures = new Map<FakeWrite["kind"], Error>();
  let counter = 0;
  const next = (prefix: string) => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
  const maybeFail = (kind: FakeWrite["kind"]) => {
    const err = failures.get(kind);
    if (err) {
      failures.delete(kind);
      throw err;
    }
  };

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
        maybeFail("createProject");
        writes.push({ slug, kind: "createProject", input: { ...input } });
        const team = ws.teams.find((t) => t.id === input.teamId);
        const project: LinearProject = {
          id: `${slug}-created-${writes.filter((w) => w.kind === "createProject").length}`,
          name: input.name,
          labelNames: [],
          teams: team ? [{ id: team.id, key: team.key }] : [],
        };
        ws.projects.push(project);
        ws.issues[project.id] = [];
        return structuredClone(project);
      },
      getIssue: async (id) => structuredClone(ws.fullIssues?.[id] ?? null),
      getTeamContext: async (teamId) => {
        const ctx = ws.contexts?.[teamId];
        if (!ctx) throw new MappingError(`test: no team context ${teamId}`);
        return structuredClone(ctx);
      },
      createIssue: async (input) => {
        maybeFail("createIssue");
        const id = next(`${slug}-issue`);
        writes.push({ slug, kind: "createIssue", input: structuredClone(input), id });
        return { id, identifier: `${slug.toUpperCase()}-${counter}` };
      },
      updateIssue: async (id, input) => {
        maybeFail("updateIssue");
        writes.push({ slug, kind: "updateIssue", id, input: structuredClone(input) });
      },
      createIssueLabel: async (input) => {
        maybeFail("createIssueLabel");
        const id = next(`${slug}-label`);
        writes.push({ slug, kind: "createIssueLabel", input: { ...input }, id });
        ws.contexts?.[input.teamId]?.labels.push({ id, name: input.name });
        return { id, name: input.name };
      },
      createComment: async (input) => {
        maybeFail("createComment");
        const id = next(`${slug}-comment`);
        writes.push({ slug, kind: "createComment", input: { ...input }, id });
        return { id };
      },
      getComment: async (id) => structuredClone(ws.comments?.[id] ?? null),
      updateComment: async (id, body) => {
        maybeFail("updateComment");
        writes.push({ slug, kind: "updateComment", id, body });
      },
    };
  };
  return {
    writes,
    failNext: (kind, error) => {
      failures.set(kind, error);
    },
    forWorkspace: port,
  };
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
