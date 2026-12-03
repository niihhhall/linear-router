/**
 * Linking a hub project to one client project (R5, R6, R7, R28).
 *
 * propose: checks and saves a proposed link, and builds the plan. No Linear writes.
 * preview: builds the plan again from Linear.
 * confirm: runs only for the exact plan the operator saw (plan hash). Test mode and caps are
 *   checked before any write (R18, R19). A new link creates the mirror project once; an existing
 *   client project only joins matched issues. One copy job per hub only issue is queued for the
 *   worker (T07). The link becomes active.
 * onHubProjectChanged: the `client:<slug>` label on a hub project makes a proposal.
 */

import type { LinearPort, LinearPorts, LinearProject } from "../adapters/linear-port.js";
import type { LogPort } from "../adapters/log-port.js";
import type { Link, StorePort } from "../adapters/store-port.js";
import { type ErrorCode, GuardrailError, RouterError } from "../domain/errors.js";
import type { Guardrails } from "../domain/guardrails.js";
import {
  buildMatchPlan,
  clientSlugFromLabels,
  hasLabel,
  type MatchPlan,
} from "../domain/link-plan.js";
import type { Registry } from "../domain/registry.js";

export interface LinkDeps {
  registry: Registry;
  ports: LinearPorts;
  store: StorePort;
  guardrails: Guardrails;
  log: LogPort;
}

export interface ProposeInput {
  hubProjectId: string;
  clientSlug: string;
  /** Needed when the client workspace has more than one team. */
  clientTeamKey?: string;
  /** Link to this existing client project instead of creating one (R28). */
  clientProjectId?: string;
}

export interface Proposal {
  link: Link;
  mode: "new_project" | "existing_project";
  hubProjectName: string;
  clientProjectName: string | null;
  clientTeamKey: string;
  plan: MatchPlan;
}

export interface ConfirmInput {
  /** The hash of the plan the operator saw. */
  planHash: string;
  confirmedBy: string;
}

export interface ConfirmResult {
  link: Link;
  matched: number;
  queued: number;
  createdProjectId: string | null;
}

/** Job type the worker (T07) handles to copy one hub issue into the linked client project. */
export const COPY_ISSUE_JOB = "RouterCopyIssue";

function requireClient(registry: Registry, slug: string) {
  const workspace = registry.get(slug); // ConfigError when unknown
  if (workspace.role !== "client") {
    throw new GuardrailError(
      `workspace "${slug}" is the hub; a link goes from the hub to a client`,
    );
  }
  return workspace;
}

type ReadDeps = Pick<LinkDeps, "registry" | "ports" | "guardrails">;

async function requireHubProject(deps: ReadDeps, projectId: string): Promise<LinearProject> {
  const project = await deps.ports.forWorkspace(deps.registry.hub().slug).getProject(projectId);
  if (!project)
    throw new GuardrailError(`hub project ${projectId} was not found or the app cannot see it`);
  if (hasLabel(project.labelNames, deps.guardrails.internalLabel)) {
    throw new GuardrailError(`hub project ${projectId} is internal and never leaves the hub (R10)`);
  }
  return project;
}

async function pickTeam(
  deps: ReadDeps,
  clientSlug: string,
  teamKey: string | undefined,
  clientProject: LinearProject | null,
): Promise<{ id: string; key: string }> {
  const teams = clientProject
    ? clientProject.teams
    : await deps.ports.forWorkspace(clientSlug).listTeams();
  if (teamKey !== undefined) {
    const team = teams.find((t) => t.key.toLowerCase() === teamKey.toLowerCase());
    if (!team)
      throw new GuardrailError(
        `team ${teamKey} was not found for this link in workspace "${clientSlug}"`,
      );
    return { id: team.id, key: team.key };
  }
  const only = teams.length === 1 ? teams[0] : undefined;
  if (!only) {
    throw new GuardrailError(
      `workspace "${clientSlug}" has ${teams.length} teams for this link; name the team with its key`,
    );
  }
  return { id: only.id, key: only.key };
}

async function buildProposal(link: Link, deps: LinkDeps): Promise<Proposal> {
  const hubProject = await requireHubProject(deps, link.hubProjectId);
  const clientPort = deps.ports.forWorkspace(link.clientSlug);
  let clientProject: LinearProject | null = null;
  if (link.clientProjectId !== null) {
    clientProject = await clientPort.getProject(link.clientProjectId);
    if (!clientProject) {
      throw new GuardrailError(
        `client project ${link.clientProjectId} was not found or the app cannot see it`,
      );
    }
  }
  const hubIssues = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .listProjectIssues(hubProject.id);
  const clientIssues = clientProject ? await clientPort.listProjectIssues(clientProject.id) : [];
  const teamKey =
    clientProject?.teams.find((t) => t.id === link.clientTeamId)?.key ??
    (await clientPort.listTeams()).find((t) => t.id === link.clientTeamId)?.key ??
    "?";
  return {
    link,
    mode: clientProject ? "existing_project" : "new_project",
    hubProjectName: hubProject.name,
    clientProjectName: clientProject?.name ?? null,
    clientTeamKey: teamKey,
    plan: buildMatchPlan(hubIssues, clientIssues, { internalLabel: deps.guardrails.internalLabel }),
  };
}

const planCounts = (plan: MatchPlan) => ({
  matched: plan.matched.length,
  hubOnly: plan.hubOnly.length,
  clientOnly: plan.clientOnly.length,
  duplicateTitles: plan.duplicateTitles.length,
  planHash: plan.hash,
});

export async function proposeLink(input: ProposeInput, deps: LinkDeps): Promise<Proposal> {
  requireClient(deps.registry, input.clientSlug);
  const hubProject = await requireHubProject(deps, input.hubProjectId);
  const labelled = clientSlugFromLabels(hubProject.labelNames);
  if (labelled !== null && labelled !== input.clientSlug) {
    throw new GuardrailError(
      `hub project ${input.hubProjectId} has the label client:${labelled}, not client:${input.clientSlug} (R7)`,
    );
  }

  const live = await deps.store.findLiveLinkByHubProject(input.hubProjectId);
  if (live) {
    if (live.clientSlug !== input.clientSlug) {
      throw new GuardrailError(
        `hub project ${input.hubProjectId} is already linked to another client (R7)`,
      );
    }
    return buildProposal(live, deps);
  }

  let clientProject: LinearProject | null = null;
  if (input.clientProjectId !== undefined) {
    clientProject = await deps.ports
      .forWorkspace(input.clientSlug)
      .getProject(input.clientProjectId);
    if (!clientProject) {
      throw new GuardrailError(
        `client project ${input.clientProjectId} was not found or the app cannot see it`,
      );
    }
  }
  const team = await pickTeam(deps, input.clientSlug, input.clientTeamKey, clientProject);

  const link = await deps.store.createLink({
    hubProjectId: input.hubProjectId,
    clientSlug: input.clientSlug,
    clientTeamId: team.id,
    clientProjectId: clientProject?.id ?? null,
  });
  const proposal = await buildProposal(link, deps);
  deps.log.info("link.proposed", {
    linkId: link.id,
    client: input.clientSlug,
    mode: proposal.mode,
    ...planCounts(proposal.plan),
  });
  return proposal;
}

export async function previewLink(linkId: string, deps: LinkDeps): Promise<Proposal> {
  const link = await deps.store.getLink(linkId);
  if (!link) throw new GuardrailError(`link ${linkId} does not exist`);
  return buildProposal(link, deps);
}

export async function confirmLink(
  linkId: string,
  input: ConfirmInput,
  deps: LinkDeps,
): Promise<ConfirmResult> {
  const { registry, store, guardrails, log } = deps;
  const link = await store.getLink(linkId);
  if (!link) throw new GuardrailError(`link ${linkId} does not exist`);
  if (link.status !== "proposed")
    throw new GuardrailError(`link ${linkId} is not proposed (status ${link.status})`);

  const proposal = await buildProposal(link, deps);
  const { plan } = proposal;
  if (plan.hash !== input.planHash) {
    throw new GuardrailError(
      "the plan changed since it was shown; preview again and confirm the new plan",
    );
  }

  // Every check before the first write.
  registry.assertWriteAllowed(link.clientSlug);
  const needsProject = link.clientProjectId === null;
  const writes = (needsProject ? 1 : 0) + plan.hubOnly.length;
  if (writes > guardrails.maxWritesPerJob) {
    throw new GuardrailError(
      `the first copy needs ${writes} writes, over the write cap of ${guardrails.maxWritesPerJob} (R18); ask the operator`,
    );
  }
  if (registry.isTestMode() && plan.hubOnly.length > guardrails.testMaxIssuesPerRun) {
    throw new GuardrailError(
      `a test run allows ${guardrails.testMaxIssuesPerRun} issues; this link would copy ${plan.hubOnly.length} (R19)`,
    );
  }

  let current = link;
  let createdProjectId: string | null = null;
  if (needsProject) {
    const created = await deps.ports
      .forWorkspace(link.clientSlug)
      .createProject({ name: proposal.hubProjectName, teamId: link.clientTeamId });
    createdProjectId = created.id;
    log.info("link.project_created", {
      linkId,
      client: link.clientSlug,
      clientProjectId: created.id,
    });
    current = await store.updateLink(linkId, { clientProjectId: created.id });
  }

  for (const pair of plan.matched) {
    await store.saveMapping({
      linkId,
      entity: "issue",
      hubId: pair.hub.id,
      clientId: pair.client.id,
      lastHash: null,
      lastWrittenAt: null,
      lastWrittenSide: null,
    });
  }

  const hubSlug = registry.hub().slug;
  for (const issue of plan.hubOnly) {
    await store.enqueueJob({
      // Fixed id per link and issue, so a second confirm never queues a second copy.
      deliveryId: `router-copy:${linkId}:${issue.id}`,
      sourceSlug: hubSlug,
      type: COPY_ISSUE_JOB,
      action: "create",
      payload: { linkId, hubIssueId: issue.id },
    });
  }

  current = await store.updateLink(linkId, { status: "active", confirmedBy: input.confirmedBy });
  log.info("link.confirmed", { linkId, client: link.clientSlug, ...planCounts(plan) });
  return {
    link: current,
    matched: plan.matched.length,
    queued: plan.hubOnly.length,
    createdProjectId,
  };
}

export type TriggerResult =
  | { outcome: "proposed" | "already_linked"; linkId: string }
  | { outcome: "no_client_label" | "not_found" }
  | { outcome: "refused"; errorClass: ErrorCode };

/** Called by the worker for a hub project webhook. Reads the labels from Linear, not the payload. */
export async function onHubProjectChanged(
  input: { projectId: string },
  deps: LinkDeps,
): Promise<TriggerResult> {
  try {
    const project = await deps.ports
      .forWorkspace(deps.registry.hub().slug)
      .getProject(input.projectId);
    if (!project) return { outcome: "not_found" };
    const slug = clientSlugFromLabels(project.labelNames);
    if (slug === null) return { outcome: "no_client_label" };
    const proposal = await proposeLink({ hubProjectId: input.projectId, clientSlug: slug }, deps);
    return {
      outcome: proposal.link.status === "proposed" ? "proposed" : "already_linked",
      linkId: proposal.link.id,
    };
  } catch (err) {
    if (!(err instanceof RouterError)) throw err;
    deps.log.warn("link.trigger_refused", { hubProjectId: input.projectId, errorClass: err.code });
    return { outcome: "refused", errorClass: err.code };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A project id is used as it is; a name must match exactly one project in that workspace. */
export async function resolveProjectId(port: LinearPort, idOrName: string): Promise<string> {
  if (UUID.test(idOrName)) return idOrName;
  const found = await port.findProjectsByName(idOrName);
  const only = found.length === 1 ? found[0] : undefined;
  if (!only) {
    throw new GuardrailError(
      found.length === 0
        ? `no project is named "${idOrName}"; check the name or use the project id`
        : `${found.length} projects are named "${idOrName}"; use the project id`,
    );
  }
  return only.id;
}

export interface DryRun {
  mode: Proposal["mode"];
  hubProjectName: string;
  clientProjectName: string | null;
  clientTeamKey: string;
  plan: MatchPlan;
}

/** The same checks and plan as `proposeLink`, with no store and no writes. */
export async function dryRunPlan(input: ProposeInput, deps: ReadDeps): Promise<DryRun> {
  requireClient(deps.registry, input.clientSlug);
  const hubProject = await requireHubProject(deps, input.hubProjectId);
  const labelled = clientSlugFromLabels(hubProject.labelNames);
  if (labelled !== null && labelled !== input.clientSlug) {
    throw new GuardrailError(
      `hub project ${input.hubProjectId} has the label client:${labelled}, not client:${input.clientSlug} (R7)`,
    );
  }
  const clientPort = deps.ports.forWorkspace(input.clientSlug);
  let clientProject: LinearProject | null = null;
  if (input.clientProjectId !== undefined) {
    clientProject = await clientPort.getProject(input.clientProjectId);
    if (!clientProject) {
      throw new GuardrailError(
        `client project ${input.clientProjectId} was not found or the app cannot see it`,
      );
    }
  }
  const team = await pickTeam(deps, input.clientSlug, input.clientTeamKey, clientProject);
  const hubIssues = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .listProjectIssues(hubProject.id);
  const clientIssues = clientProject ? await clientPort.listProjectIssues(clientProject.id) : [];
  return {
    mode: clientProject ? "existing_project" : "new_project",
    hubProjectName: hubProject.name,
    clientProjectName: clientProject?.name ?? null,
    clientTeamKey: team.key,
    plan: buildMatchPlan(hubIssues, clientIssues, { internalLabel: deps.guardrails.internalLabel }),
  };
}
