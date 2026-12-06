/**
 * MCP tools of the router (T13 R16, T14 R17). Plain modules with a zod input and one handler each,
 * so tests call them without an MCP transport; `server.ts` registers them.
 *
 * Pass-through tools take a `workspace` slug and act in that workspace only, as the Workspace
 * Router app. Test mode and the hub `Router Test` rule apply to every write (Linear service). A write
 * through MCP is made by the router's own app user, so its webhook is skipped by the echo guard: the
 * tool queues a follow up job, and the worker copies the change to the linked workspace.
 *
 * Link tools need the database. Changes to links and resync need `confirm: true`.
 */

import { z } from "zod";
import { FOLLOW_UP_JOB, type FollowUpPayload, queueFollowUp } from "../actions/follow-up.js";
import {
  COPY_ISSUE_JOB,
  confirmLink,
  type LinkDeps,
  type Proposal,
  proposeLink,
  resolveProjectId,
} from "../actions/link.js";
import type { SyncDeps } from "../actions/sync-issue.js";
import { SYNC_PROJECT_JOB } from "../actions/sync-project.js";
import type { LinearPort } from "../adapters/linear-port.js";
import type { EntityKind, StorePort } from "../adapters/store-port.js";
import { ConfigError, GuardrailError, MappingError } from "../domain/errors.js";

export type McpDeps = Omit<SyncDeps, "store"> & {
  /** Null in the local stdio MCP when no database is reachable; link tools then refuse. */
  store: StorePort | null;
};

export interface RouterTool {
  name: string;
  description: string;
  /** zod raw shape, given to the MCP SDK as the input schema. */
  input: z.ZodRawShape;
  run(args: Record<string, unknown>, deps: McpDeps): Promise<unknown>;
}

const workspace = z
  .string()
  .min(1)
  .describe("Workspace slug from config/workspaces.yaml, for example markeye");
const confirmTrue = z.literal(true).describe("Must be true: this changes a link or queues writes");

const now = (deps: McpDeps) => (deps.now ?? (() => new Date()))();

function portFor(deps: McpDeps, slug: string): LinearPort {
  deps.registry.get(slug); // ConfigError for an unknown workspace (R2)
  return deps.ports.forWorkspace(slug);
}

function needStore(deps: McpDeps): StorePort {
  if (!deps.store) {
    throw new ConfigError(
      "this tool needs the router database; use the hosted MCP on router-web (/mcp)",
    );
  }
  return deps.store;
}

/** Queues the follow up sync when a database is there; says so when it is not. */
async function followUp(deps: McpDeps, payload: FollowUpPayload): Promise<string> {
  if (!deps.store)
    return "not queued: no database here, so the change is not copied to a linked workspace";
  const jobId = await queueFollowUp(deps.store, deps.registry.hub().slug, payload, now(deps));
  return `queued ${FOLLOW_UP_JOB} job ${jobId}`;
}

function define<S extends z.ZodRawShape>(tool: {
  name: string;
  description: string;
  input: S;
  run(args: z.infer<z.ZodObject<S>>, deps: McpDeps): Promise<unknown>;
}): RouterTool {
  const schema = z.object(tool.input).strict();
  return {
    name: tool.name,
    description: tool.description,
    input: tool.input,
    run: (args, deps) => tool.run(schema.parse(args), deps),
  };
}

async function teamIdFor(port: LinearPort, team: string): Promise<string> {
  const teams = await port.listTeams();
  const found = teams.find((t) => t.id === team || t.key.toLowerCase() === team.toLowerCase());
  if (!found) throw new MappingError(`no team "${team}" in this workspace; use list_teams`);
  return found.id;
}

async function stateIdFor(
  port: LinearPort,
  teamId: string,
  state: string | undefined,
): Promise<string> {
  const ctx = await port.getTeamContext(teamId);
  const byPosition = [...ctx.states].sort((a, b) => a.position - b.position);
  const chosen = state
    ? byPosition.find((s) => s.name.toLowerCase() === state.toLowerCase())
    : (byPosition.find((s) => s.type === "unstarted") ??
      byPosition.find((s) => s.type === "backlog"));
  if (!chosen) throw new MappingError(`no state "${state ?? "unstarted"}" in this team`);
  return chosen.id;
}

// T13 pass-through tools.

const listTeams = define({
  name: "list_teams",
  description: "List the teams of one workspace (id, key, name).",
  input: { workspace },
  run: async ({ workspace: ws }, deps) => portFor(deps, ws).listTeams(),
});

const listProjects = define({
  name: "list_projects",
  description: "List up to 100 projects of one workspace (id, name, labels, teams).",
  input: { workspace },
  run: async ({ workspace: ws }, deps) => portFor(deps, ws).listProjects(),
});

const listIssues = define({
  name: "list_issues",
  description: "List the issues of one project in one workspace. Project by id or exact name.",
  input: { workspace, project: z.string().min(1) },
  run: async ({ workspace: ws, project }, deps) => {
    const port = portFor(deps, ws);
    return port.listProjectIssues(await resolveProjectId(port, project));
  },
});

const getIssue = define({
  name: "get_issue",
  description: "Get one issue of one workspace by its id.",
  input: { workspace, issue_id: z.string().min(1) },
  run: async ({ workspace: ws, issue_id }, deps) => {
    const issue = await portFor(deps, ws).getIssue(issue_id);
    if (!issue) throw new GuardrailError(`issue ${issue_id} was not found in workspace "${ws}"`);
    return issue;
  },
});

const createIssue = define({
  name: "create_issue",
  description:
    "Create an issue in one project of one workspace. Team by key or id, project by id or exact name, state by name (default: the first unstarted state).",
  input: {
    workspace,
    team: z.string().min(1),
    project: z.string().min(1),
    title: z.string().min(1).max(255),
    description: z.string().max(100_000).optional(),
    priority: z.number().int().min(0).max(4).optional(),
    state: z.string().min(1).optional(),
  },
  run: async (a, deps) => {
    const port = portFor(deps, a.workspace);
    const teamId = await teamIdFor(port, a.team);
    const projectId = await resolveProjectId(port, a.project);
    const created = await port.createIssue({
      teamId,
      projectId,
      title: a.title,
      description: a.description ?? null,
      priority: a.priority ?? 0,
      dueDate: null,
      stateId: await stateIdFor(port, teamId, a.state),
      labelIds: [],
      assigneeId: null,
      parentId: null,
    });
    return {
      ...created,
      sync: await followUp(deps, { kind: "issue", workspace: a.workspace, id: created.id }),
    };
  },
});

const updateIssue = define({
  name: "update_issue",
  description: "Change the title, description, priority or state (by name) of one issue.",
  input: {
    workspace,
    issue_id: z.string().min(1),
    title: z.string().min(1).max(255).optional(),
    description: z.string().max(100_000).optional(),
    priority: z.number().int().min(0).max(4).optional(),
    state: z.string().min(1).optional(),
  },
  run: async (a, deps) => {
    const port = portFor(deps, a.workspace);
    const input: Parameters<LinearPort["updateIssue"]>[1] = {};
    if (a.title !== undefined) input.title = a.title;
    if (a.description !== undefined) input.description = a.description;
    if (a.priority !== undefined) input.priority = a.priority;
    if (a.state !== undefined) {
      const issue = await port.getIssue(a.issue_id);
      if (!issue?.teamId) throw new GuardrailError(`issue ${a.issue_id} was not found`);
      input.stateId = await stateIdFor(port, issue.teamId, a.state);
    }
    if (Object.keys(input).length === 0)
      throw new GuardrailError("give at least one field to change");
    await port.updateIssue(a.issue_id, input);
    return {
      updated: a.issue_id,
      sync: await followUp(deps, { kind: "issue", workspace: a.workspace, id: a.issue_id }),
    };
  },
});

const saveComment = define({
  name: "save_comment",
  description:
    "Add a comment to one issue of one workspace. Text starting with [internal] in the hub stays in the hub.",
  input: { workspace, issue_id: z.string().min(1), body: z.string().min(1).max(100_000) },
  run: async (a, deps) => {
    const created = await portFor(deps, a.workspace).createComment({
      issueId: a.issue_id,
      body: a.body,
    });
    return {
      ...created,
      sync: await followUp(deps, { kind: "comment", workspace: a.workspace, id: created.id }),
    };
  },
});

const updateProject = define({
  name: "update_project",
  description:
    "Change the summary or body of one project of one workspace. Project by id or exact name.",
  input: {
    workspace,
    project: z.string().min(1),
    description: z.string().max(255).optional(),
    content: z.string().max(100_000).optional(),
  },
  run: async (a, deps) => {
    const port = portFor(deps, a.workspace);
    const projectId = await resolveProjectId(port, a.project);
    if (a.description === undefined && a.content === undefined) {
      throw new GuardrailError("give description or content");
    }
    await port.updateProject(projectId, {
      ...(a.description !== undefined ? { description: a.description } : {}),
      ...(a.content !== undefined ? { content: a.content } : {}),
    });
    return {
      updated: projectId,
      sync: await followUp(deps, { kind: "project", workspace: a.workspace, id: projectId }),
    };
  },
});

// T14 link tools.

const listWorkspaces = define({
  name: "list_workspaces",
  description: "List the registered workspaces (slug, role, test) with their live link count.",
  input: {},
  run: async (_a, deps) => {
    const links = deps.store ? await deps.store.listLinks() : null;
    return {
      testMode: deps.registry.isTestMode(),
      workspaces: deps.registry.list().map((w) => ({
        slug: w.slug,
        role: w.role,
        test: w.test,
        liveLinks:
          links === null
            ? null
            : links.filter((l) => w.role === "hub" || l.clientSlug === w.slug).length,
      })),
    };
  },
});

const planView = (p: Proposal) => ({
  linkId: p.link.id,
  status: p.link.status,
  mode: p.mode,
  hubProject: p.hubProjectName,
  clientProject: p.clientProjectName,
  clientTeam: p.clientTeamKey,
  planHash: p.plan.hash,
  matched: p.plan.matched.map((m) => ({
    hub: m.hub.identifier,
    client: m.client.identifier,
    title: m.hub.title,
  })),
  hubOnly: p.plan.hubOnly.map((i) => ({ identifier: i.identifier, title: i.title })),
  clientOnly: p.plan.clientOnly.map((i) => ({ identifier: i.identifier, title: i.title })),
  duplicateTitles: p.plan.duplicateTitles.map((d) => d.title),
  skipped: p.plan.skipped,
});

const linkClientProject = define({
  name: "link_client_project",
  description:
    "Link a hub project to a client workspace. Step 1 (no confirm): give hub_project and client; returns the plan, link_id and plan_hash, and writes nothing. Step 2: give confirm true, link_id and the same plan_hash to run that exact plan.",
  input: {
    hub_project: z.string().min(1).optional().describe("Hub project id or exact name (step 1)"),
    client: z.string().min(1).optional().describe("Client workspace slug (step 1)"),
    client_project: z
      .string()
      .min(1)
      .optional()
      .describe("Existing client project id or name (step 1)"),
    team: z
      .string()
      .min(1)
      .optional()
      .describe("Client team key, when it has more than one (step 1)"),
    confirm: z.boolean().optional(),
    link_id: z.string().min(1).optional(),
    plan_hash: z.string().min(1).optional(),
  },
  run: async (a, deps) => {
    const store = needStore(deps);
    const linkDeps: LinkDeps = { ...deps, store };
    if (a.confirm === true) {
      if (!a.link_id || !a.plan_hash) {
        throw new GuardrailError("confirm needs link_id and plan_hash from step 1");
      }
      const r = await confirmLink(
        a.link_id,
        { planHash: a.plan_hash, confirmedBy: "operator (mcp)" },
        linkDeps,
      );
      return {
        linkId: r.link.id,
        status: r.link.status,
        createdProjectId: r.createdProjectId,
        matched: r.matched,
        queued: r.queued,
      };
    }
    if (!a.hub_project || !a.client)
      throw new GuardrailError("step 1 needs hub_project and client");
    const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
    const p = await proposeLink(
      {
        hubProjectId: await resolveProjectId(hubPort, a.hub_project),
        clientSlug: a.client,
        ...(a.client_project
          ? { clientProjectId: await resolveProjectId(portFor(deps, a.client), a.client_project) }
          : {}),
        ...(a.team ? { clientTeamKey: a.team } : {}),
      },
      linkDeps,
    );
    return {
      ...planView(p),
      next: "check the plan, then call again with confirm true, link_id and plan_hash",
    };
  },
});

const unlinkClientProject = define({
  name: "unlink_client_project",
  description: "Stop syncing a link. Nothing in Linear is changed or deleted.",
  input: { link_id: z.string().min(1), confirm: confirmTrue },
  run: async (a, deps) => {
    const store = needStore(deps);
    const link = await store.getLink(a.link_id);
    if (!link) throw new GuardrailError(`link ${a.link_id} does not exist`);
    if (link.status === "unlinked") return { linkId: link.id, status: "unlinked", changed: false };
    const r = await store.updateLink(link.id, { status: "unlinked" });
    deps.log.info("link.unlinked", { linkId: link.id, client: link.clientSlug, by: "mcp" });
    return { linkId: r.id, status: r.status, changed: true };
  },
});

const ENTITIES: EntityKind[] = [
  "issue",
  "comment",
  "milestone",
  "document",
  "project",
  "project_update",
];

const syncStatus = define({
  name: "sync_status",
  description:
    "Show links, or for one link its mapped item counts and the last sync log rows (codes only).",
  input: { link_id: z.string().min(1).optional() },
  run: async (a, deps) => {
    const store = needStore(deps);
    if (!a.link_id) {
      return (await store.listLinks({ all: true })).map((l) => ({
        linkId: l.id,
        client: l.clientSlug,
        status: l.status,
        hubProjectId: l.hubProjectId,
        clientProjectId: l.clientProjectId,
      }));
    }
    const link = await store.getLink(a.link_id);
    if (!link) throw new GuardrailError(`link ${a.link_id} does not exist`);
    const counts: Record<string, number> = {};
    for (const e of ENTITIES) counts[e] = await store.countMappings(link.id, e);
    const log = (await store.listLog({ linkId: link.id })).slice(-20).map((r) => ({
      at: r.at.toISOString(),
      step: r.step,
      result: r.result,
      errorClass: r.errorClass,
      conflictFields: r.conflict?.fields ?? null,
    }));
    return { link, mapped: counts, lastLog: log };
  },
});

const resync = define({
  name: "resync",
  description:
    "Queue a full sync of one active link: every hub project issue and the project details. Writes follow the caps and test mode.",
  input: { link_id: z.string().min(1), confirm: confirmTrue },
  run: async (a, deps) => {
    const store = needStore(deps);
    const link = await store.getLink(a.link_id);
    if (!link) throw new GuardrailError(`link ${a.link_id} does not exist`);
    if (link.status !== "active")
      throw new GuardrailError(`link ${a.link_id} is not active (status ${link.status})`);
    const hubSlug = deps.registry.hub().slug;
    const issues = await deps.ports.forWorkspace(hubSlug).listProjectIssues(link.hubProjectId);
    if (issues.length > deps.guardrails.maxWritesPerHourPerWorkspace) {
      throw new GuardrailError(
        `resync would queue ${issues.length} issues, over ${deps.guardrails.maxWritesPerHourPerWorkspace} writes per hour (R18); ask the operator`,
      );
    }
    const stamp = now(deps).getTime();
    for (const issue of issues) {
      await store.enqueueJob(
        {
          deliveryId: `resync:${link.id}:${issue.id}:${stamp}`,
          sourceSlug: hubSlug,
          type: COPY_ISSUE_JOB,
          action: "update",
          payload: { linkId: link.id, hubIssueId: issue.id },
        },
        now(deps),
      );
    }
    await store.enqueueJob(
      {
        deliveryId: `resync:${link.id}:project:${stamp}`,
        sourceSlug: hubSlug,
        type: SYNC_PROJECT_JOB,
        action: "update",
        payload: { linkId: link.id },
      },
      now(deps),
    );
    deps.log.info("link.resync", {
      linkId: link.id,
      client: link.clientSlug,
      issues: issues.length,
    });
    return { linkId: link.id, queuedIssues: issues.length, queuedProject: true };
  },
});

export const ROUTER_TOOLS: readonly RouterTool[] = [
  listWorkspaces,
  listTeams,
  listProjects,
  listIssues,
  getIssue,
  createIssue,
  updateIssue,
  saveComment,
  updateProject,
  linkClientProject,
  unlinkClientProject,
  syncStatus,
  resync,
];
