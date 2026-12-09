/** In-memory Linear for action tests: projects, issues, team details per workspace, and a write log. */

import type {
  IssueCreateInput,
  IssueRelation,
  IssueUpdateInput,
  LinearComment,
  LinearDocument,
  LinearIssueSummary,
  LinearPort,
  LinearPorts,
  LinearProject,
  LinearProjectUpdate,
  LinearTeam,
  MilestoneCreateInput,
  MilestoneUpdateInput,
  ProjectDetails,
  ProjectHealth,
  ProjectStatus,
  ProjectUpdateInput,
  TeamCycles,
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
  /** Project details by project id (T12). Writes change them, like Linear. */
  details?: Record<string, ProjectDetails>;
  statuses?: ProjectStatus[];
  /** Documents by id (T22). Writes change them, like Linear. */
  documents?: Record<string, LinearDocument>;
  /** Issue relations of the workspace. Writes add to them. */
  relations?: IssueRelation[];
  /** Project updates by id. Writes change them, like Linear. */
  projectUpdates?: Record<string, LinearProjectUpdate>;
  /** Cycles by team id (T23). */
  cycles?: Record<string, TeamCycles>;
  /** Issue links (attachments) by issue id (T21). Writes add to them. */
  links?: Record<string, { url: string; title: string }[]>;
}

export type FakeWrite =
  | { slug: string; kind: "createProject"; input: { name: string; teamId: string } }
  | { slug: string; kind: "createIssue"; input: IssueCreateInput; id: string }
  | { slug: string; kind: "updateIssue"; id: string; input: IssueUpdateInput }
  | { slug: string; kind: "createIssueLabel"; input: { teamId: string; name: string }; id: string }
  | { slug: string; kind: "createComment"; input: { issueId: string; body: string }; id: string }
  | { slug: string; kind: "updateComment"; id: string; body: string }
  | { slug: string; kind: "updateProject"; id: string; input: ProjectUpdateInput }
  | { slug: string; kind: "createMilestone"; input: MilestoneCreateInput; id: string }
  | { slug: string; kind: "updateMilestone"; id: string; input: MilestoneUpdateInput }
  | {
      slug: string;
      kind: "createDocument";
      input: { projectId: string; title: string; content: string };
      id: string;
    }
  | {
      slug: string;
      kind: "updateDocument";
      id: string;
      input: { title?: string; content?: string };
    }
  | {
      slug: string;
      kind: "createProjectUpdate";
      input: { projectId: string; body: string; health: ProjectHealth | null };
      id: string;
    }
  | {
      slug: string;
      kind: "updateProjectUpdate";
      id: string;
      input: { body?: string; health?: ProjectHealth | null };
    }
  | { slug: string; kind: "createIssueRelation"; input: IssueRelation; id: string }
  | {
      slug: string;
      kind: "createIssueLink";
      input: { issueId: string; url: string; title: string };
      id: string;
    };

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
      listProjects: async () => structuredClone(ws.projects),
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
      listIssueComments: async (issueId) =>
        structuredClone(
          Object.values(ws.comments ?? {})
            .filter((c) => c.issueId === issueId)
            .sort((a, b) => (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt)),
        ),
      updateComment: async (id, body) => {
        maybeFail("updateComment");
        writes.push({ slug, kind: "updateComment", id, body });
      },
      getProjectDetails: async (id) => structuredClone(ws.details?.[id] ?? null),
      listProjectStatuses: async () => structuredClone(ws.statuses ?? []),
      updateProject: async (id, input) => {
        maybeFail("updateProject");
        writes.push({ slug, kind: "updateProject", id, input: structuredClone(input) });
        const d = ws.details?.[id];
        if (d) {
          if (input.description !== undefined) d.description = input.description;
          if (input.content !== undefined) d.content = input.content;
          const status = ws.statuses?.find((s) => s.id === input.statusId);
          if (status) d.status = { id: status.id, name: status.name, type: status.type };
        }
      },
      createMilestone: async (input) => {
        maybeFail("createMilestone");
        const id = next(`${slug}-milestone`);
        writes.push({ slug, kind: "createMilestone", input: structuredClone(input), id });
        ws.details?.[input.projectId]?.milestones.push({
          id,
          name: input.name,
          description: input.description,
          targetDate: input.targetDate,
          updatedAt: "2026-12-03T12:00:00.000Z",
        });
        return { id };
      },
      updateMilestone: async (id, input) => {
        maybeFail("updateMilestone");
        writes.push({ slug, kind: "updateMilestone", id, input: structuredClone(input) });
        for (const d of Object.values(ws.details ?? {})) {
          const m = d.milestones.find((x) => x.id === id);
          if (m) Object.assign(m, input);
        }
      },
      getDocument: async (id) => structuredClone(ws.documents?.[id] ?? null),
      createDocument: async (input) => {
        maybeFail("createDocument");
        const id = next(`${slug}-document`);
        writes.push({ slug, kind: "createDocument", input: { ...input }, id });
        if (ws.documents) {
          ws.documents[id] = {
            id,
            title: input.title,
            content: input.content,
            projectId: input.projectId,
            updatedAt: "2026-12-03T12:00:00.000Z",
            archivedAt: null,
            trashed: false,
          };
        }
        return { id };
      },
      updateDocument: async (id, input) => {
        maybeFail("updateDocument");
        writes.push({ slug, kind: "updateDocument", id, input: { ...input } });
        const d = ws.documents?.[id];
        if (d) Object.assign(d, input);
      },
      getProjectUpdate: async (id) => structuredClone(ws.projectUpdates?.[id] ?? null),
      listProjectUpdates: async (projectId, first = 10) =>
        structuredClone(
          Object.values(ws.projectUpdates ?? {})
            .filter((u) => u.projectId === projectId)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, first),
        ),
      createProjectUpdate: async (input) => {
        maybeFail("createProjectUpdate");
        const id = next(`${slug}-update`);
        writes.push({ slug, kind: "createProjectUpdate", input: { ...input }, id });
        if (ws.projectUpdates) {
          ws.projectUpdates[id] = {
            id,
            projectId: input.projectId,
            body: input.body,
            health: input.health,
            authorName: "Workspace Router",
            updatedAt: "2026-12-03T12:00:00.000Z",
            archivedAt: null,
          };
        }
        return { id };
      },
      updateProjectUpdate: async (id, input) => {
        maybeFail("updateProjectUpdate");
        writes.push({ slug, kind: "updateProjectUpdate", id, input: { ...input } });
        const u = ws.projectUpdates?.[id];
        if (u) Object.assign(u, input);
      },
      listTeamCycles: async (teamId) =>
        structuredClone(ws.cycles?.[teamId] ?? { cyclesEnabled: false, cycles: [] }),
      listIssueLinks: async (issueId) => structuredClone(ws.links?.[issueId] ?? []),
      listIssueRelations: async (issueId) =>
        structuredClone(
          (ws.relations ?? []).filter((r) => r.issueId === issueId || r.relatedIssueId === issueId),
        ),
      createIssueRelation: async (input) => {
        maybeFail("createIssueRelation");
        const id = next(`${slug}-relation`);
        writes.push({ slug, kind: "createIssueRelation", input: { ...input }, id });
        ws.relations?.push({ ...input });
        return { id };
      },
      findIssueByIdentifier: async (identifier) => {
        const all = { ...(ws.fullIssues ?? {}) };
        const hit = Object.values(all).find(
          (i) => i.identifier.toUpperCase() === identifier.toUpperCase(),
        );
        return hit ? { id: hit.id, identifier: hit.identifier } : null;
      },
      createIssueLink: async (input) => {
        maybeFail("createIssueLink");
        const id = next(`${slug}-link`);
        writes.push({ slug, kind: "createIssueLink", input: { ...input }, id });
        if (ws.links) {
          const list = ws.links[input.issueId] ?? [];
          list.push({ url: input.url, title: input.title });
          ws.links[input.issueId] = list;
        }
        return { id };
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
