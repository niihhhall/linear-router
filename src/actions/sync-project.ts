/**
 * Project details and milestones both ways (T12, R15).
 *
 * Status, summary and body of a linked project, and its milestones (name, description, target
 * date), are decided per field against the last synced snapshot of both sides (newest `updatedAt`
 * wins, conflicts go to the sync log). A new milestone on one side is created on the other. A
 * removed milestone, or a hub milestone renamed to `[internal] ...`, gets `[Removed] ` in front of
 * the copy's name; nothing is ever deleted. A hub project with the `internal` label is never synced.
 *
 * Every write is planned first, then test mode, the hub `Router Test` rule and the write caps are
 * checked once, then the writes run.
 */

import type {
  LinearMilestone,
  LinearPort,
  MilestoneUpdateInput,
  ProjectDetails,
  ProjectStatus,
  ProjectUpdateInput,
} from "../adapters/linear-port.js";
import type { EntityMapping, Link } from "../adapters/store-port.js";
import type { ConflictNote } from "../domain/conflict.js";
import { GuardrailError } from "../domain/errors.js";
import { hasLabel } from "../domain/link-plan.js";
import { pickState } from "../domain/mapping.js";
import {
  isInternalTitle,
  MILESTONE_SYNC_FIELDS,
  type MilestoneValues,
  milestoneCompare,
  PROJECT_SYNC_FIELDS,
  type ProjectValues,
  parseMilestoneSnapshot,
  parseProjectSnapshot,
  projectCompare,
  REMOVED_HASH,
  removedTitle,
} from "../domain/project-sync.js";
import { planFields } from "../domain/two-way.js";
import { checkWriteCaps } from "./caps.js";
import { linkTextFor } from "./link-text.js";
import { queueNotion } from "./notion-queue.js";
import type { SyncDeps } from "./sync-issue.js";

/** Router job (from MCP `resync`, T14) that runs `syncProject` from the hub for one link. */
export const SYNC_PROJECT_JOB = "RouterSyncProject";

export interface SyncProjectInput {
  linkId: string;
  /** The side whose webhook asked for this sync. */
  source: "hub" | "client";
  jobId?: string;
}

export type ProjectOutcome =
  | "updated"
  | "unchanged"
  | "skipped_internal"
  | "skipped_not_found"
  | "skipped_not_linked";

export interface ProjectResult {
  outcome: ProjectOutcome;
  writes: number;
}

interface Op {
  side: "hub" | "client";
  step: string;
  run: () => Promise<void>;
}

const projectValues = (d: ProjectDetails): ProjectValues => ({
  description: d.description,
  content: d.content,
  status: { name: d.status.name, type: d.status.type },
});
const milestoneValues = (m: LinearMilestone): MilestoneValues => ({
  name: m.name,
  description: m.description,
  targetDate: m.targetDate,
});

export async function syncProject(input: SyncProjectInput, deps: SyncDeps): Promise<ProjectResult> {
  const { registry, ports, store, guardrails, log } = deps;
  const now = deps.now ?? (() => new Date());
  const link = await store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  if (link.status !== "active" || link.clientProjectId === null) {
    return { outcome: "skipped_not_linked", writes: 0 };
  }
  await queueNotion(deps, link.id); // project status, dates and stages show on the dashboard
  const clientProjectId = link.clientProjectId;
  registry.assertWriteAllowed(link.clientSlug); // test mode before any read or write (R19)
  const hubSlug = registry.hub().slug;
  const hubPort = ports.forWorkspace(hubSlug);
  const clientPort = ports.forWorkspace(link.clientSlug);

  const hub = await hubPort.getProjectDetails(link.hubProjectId);
  const client = await clientPort.getProjectDetails(clientProjectId);
  if (!hub || !client) return { outcome: "skipped_not_found", writes: 0 };
  if (hasLabel(hub.labelNames, guardrails.internalLabel)) {
    return { outcome: "skipped_internal", writes: 0 };
  }

  const ops: Op[] = [];
  const saves: (() => Promise<void>)[] = [];
  const conflicts: { step: string; note: ConflictNote }[] = [];
  const statuses = lazyStatuses(hubPort, clientPort);

  await planProject(link, hub, client, input.source, statuses, ops, saves, conflicts, deps);
  await planMilestones(link, hub, client, input.source, ops, saves, conflicts, deps);

  for (const c of conflicts) {
    await store.appendLog({
      jobId: input.jobId ?? null,
      linkId: link.id,
      step: c.step,
      result: "conflict",
      conflict: c.note,
    });
  }
  if (ops.length > 0) {
    if (ops.some((o) => o.side === "hub") && registry.isTestMode()) {
      registry.assertWriteAllowed(hubSlug, { hubProjectName: hub.name });
    }
    await checkWriteCaps(store, guardrails, link.clientSlug, ops.length, now());
    for (const op of ops) {
      await op.run();
      await store.appendLog({
        jobId: input.jobId ?? null,
        linkId: link.id,
        step: op.step,
        result: "ok",
      });
    }
  }
  for (const save of saves) await save();

  const outcome: ProjectOutcome = ops.length > 0 ? "updated" : "unchanged";
  log.info("sync.project", {
    linkId: link.id,
    client: link.clientSlug,
    source: input.source,
    outcome,
    writes: ops.length,
    conflicts: conflicts.length,
  });
  return { outcome, writes: ops.length };
}

function lazyStatuses(hubPort: LinearPort, clientPort: LinearPort) {
  let hub: Promise<ProjectStatus[]> | null = null;
  let client: Promise<ProjectStatus[]> | null = null;
  return {
    hub: () => {
      hub ??= hubPort.listProjectStatuses();
      return hub;
    },
    client: () => {
      client ??= clientPort.listProjectStatuses();
      return client;
    },
  };
}

async function planProject(
  link: Link,
  hub: ProjectDetails,
  client: ProjectDetails,
  source: "hub" | "client",
  statuses: ReturnType<typeof lazyStatuses>,
  ops: Op[],
  saves: (() => Promise<void>)[],
  conflicts: { step: string; note: ConflictNote }[],
  deps: SyncDeps,
): Promise<void> {
  const mapping = await deps.store.findMappingByHubId(link.id, "project", hub.id);
  const snap = parseProjectSnapshot(mapping?.lastFields);
  const hubV = projectValues(hub);
  const clientV = projectValues(client);
  const plan = planFields(
    PROJECT_SYNC_FIELDS,
    {
      now: projectCompare(hubV),
      before: snap ? projectCompare(snap.hub) : null,
      updatedAt: hub.updatedAt,
    },
    {
      now: projectCompare(clientV),
      before: snap ? projectCompare(snap.client) : null,
      updatedAt: client.updatedAt,
    },
    source,
  );
  if (plan.conflict) conflicts.push({ step: "conflict.project", note: plan.conflict });

  const hubAfter: ProjectValues = { ...hubV };
  const clientAfter: ProjectValues = { ...clientV };
  const toClient: ProjectUpdateInput = {};
  const toHub: ProjectUpdateInput = {};
  for (const f of plan.writes.client) {
    if (f === "description") {
      toClient.description = clientAfter.description =
        (await linkTextFor(hubV.description, "hub", link, deps)) ?? "";
    } else if (f === "content")
      toClient.content = clientAfter.content = await linkTextFor(hubV.content, "hub", link, deps);
    else {
      const s = await statusFor(hubV.status, await statuses.client());
      if (s) {
        toClient.statusId = s.id;
        clientAfter.status = { name: s.name, type: s.type };
      }
    }
  }
  for (const f of plan.writes.hub) {
    if (f === "description") {
      toHub.description = hubAfter.description =
        (await linkTextFor(clientV.description, "client", link, deps)) ?? "";
    } else if (f === "content")
      toHub.content = hubAfter.content = await linkTextFor(clientV.content, "client", link, deps);
    else {
      const s = await statusFor(clientV.status, await statuses.hub());
      if (s) {
        toHub.statusId = s.id;
        hubAfter.status = { name: s.name, type: s.type };
      }
    }
  }
  // Link refresh: the client did not change a text field, but the hub text with its links rewritten
  // now differs from it (a linked issue got its copy later, or the copy was made before links were
  // rewritten). Write the refreshed text; the client snapshot then holds it.
  if (snap) {
    for (const f of ["description", "content"] as const) {
      if (f in toClient || plan.writes.hub.includes(f)) continue;
      if ((clientV[f] ?? "") !== (snap.client[f] ?? "")) continue;
      const fresh = await linkTextFor(hubV[f], "hub", link, deps);
      if ((fresh ?? "") === (clientV[f] ?? "")) continue;
      if (f === "description") toClient.description = clientAfter.description = fresh ?? "";
      else toClient.content = clientAfter.content = fresh;
    }
  }
  const clientProjectId = link.clientProjectId ?? "";
  const clientPort = deps.ports.forWorkspace(link.clientSlug);
  const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
  if (Object.keys(toClient).length > 0) {
    ops.push({
      side: "client",
      step: "write.project.update",
      run: () => clientPort.updateProject(clientProjectId, toClient),
    });
  }
  if (Object.keys(toHub).length > 0) {
    ops.push({
      side: "hub",
      step: "write.hub.project.update",
      run: () => hubPort.updateProject(hub.id, toHub),
    });
  }
  const changed = Object.keys(toClient).length + Object.keys(toHub).length > 0;
  if (changed || !snap) {
    saves.push(() =>
      deps.store.saveMapping({
        linkId: link.id,
        entity: "project",
        hubId: hub.id,
        clientId: clientProjectId,
        lastHash: null,
        lastWrittenAt: changed
          ? (deps.now ?? (() => new Date()))()
          : (mapping?.lastWrittenAt ?? null),
        lastWrittenSide: Object.keys(toClient).length > 0 ? "client" : changed ? "hub" : null,
        lastFields: { hub: hubAfter, client: clientAfter },
      }),
    );
  }
}

/** A status of the same name and type, else the first of the same type; null when the type is missing. */
async function statusFor(
  wanted: { name: string; type: string },
  statuses: ProjectStatus[],
): Promise<ProjectStatus | null> {
  if (!statuses.some((s) => s.type === wanted.type)) return null;
  const id = pickState(wanted, statuses);
  return statuses.find((s) => s.id === id) ?? null;
}

async function planMilestones(
  link: Link,
  hub: ProjectDetails,
  client: ProjectDetails,
  source: "hub" | "client",
  ops: Op[],
  saves: (() => Promise<void>)[],
  conflicts: { step: string; note: ConflictNote }[],
  deps: SyncDeps,
): Promise<void> {
  const { store, guardrails } = deps;
  const now = deps.now ?? (() => new Date());
  const prefix = guardrails.internalCommentPrefix;
  const clientProjectId = link.clientProjectId ?? "";
  const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
  const clientPort = deps.ports.forWorkspace(link.clientSlug);
  const save = (m: EntityMapping) => saves.push(() => store.saveMapping(m));
  const base = (hubId: string, clientId: string) => ({
    linkId: link.id,
    entity: "milestone" as const,
    hubId,
    clientId,
    lastWrittenAt: now(),
  });
  const seenClient = new Set<string>();

  for (const h of hub.milestones) {
    const mapping = await store.findMappingByHubId(link.id, "milestone", h.id);
    const internal = isInternalTitle(h.name, prefix);
    if (!mapping) {
      if (internal) continue;
      const v = milestoneValues(h);
      let createdId = "";
      ops.push({
        side: "client",
        step: "write.milestone.create",
        run: async () => {
          createdId = (await clientPort.createMilestone({ projectId: clientProjectId, ...v })).id;
        },
      });
      saves.push(() =>
        store.saveMapping({
          ...base(h.id, createdId),
          lastHash: null,
          lastWrittenSide: "client",
          lastFields: { hub: v, client: v },
        }),
      );
      continue;
    }
    seenClient.add(mapping.clientId);
    if (mapping.lastHash === REMOVED_HASH) continue;
    const c = client.milestones.find((m) => m.id === mapping.clientId);
    if (!c) {
      // The client removed its copy: mark the hub milestone, never delete it.
      ops.push({
        side: "hub",
        step: "write.hub.milestone.removed",
        run: () => hubPort.updateMilestone(h.id, { name: removedTitle(h.name) }),
      });
      save({ ...mapping, lastHash: REMOVED_HASH, lastWrittenAt: now(), lastWrittenSide: "hub" });
      continue;
    }
    if (internal) {
      ops.push({
        side: "client",
        step: "write.milestone.removed",
        run: () => clientPort.updateMilestone(c.id, { name: removedTitle(c.name) }),
      });
      save({ ...mapping, lastHash: REMOVED_HASH, lastWrittenAt: now(), lastWrittenSide: "client" });
      continue;
    }
    const snap = parseMilestoneSnapshot(mapping.lastFields);
    const hv = milestoneValues(h);
    const cv = milestoneValues(c);
    const plan = planFields(
      MILESTONE_SYNC_FIELDS,
      {
        now: milestoneCompare(hv),
        before: snap ? milestoneCompare(snap.hub) : null,
        updatedAt: h.updatedAt,
      },
      {
        now: milestoneCompare(cv),
        before: snap ? milestoneCompare(snap.client) : null,
        updatedAt: c.updatedAt,
      },
      source,
    );
    if (plan.conflict) conflicts.push({ step: "conflict.milestone", note: plan.conflict });
    const toClient: MilestoneUpdateInput = {};
    const toHub: MilestoneUpdateInput = {};
    const hubAfter = { ...hv };
    const clientAfter = { ...cv };
    for (const f of plan.writes.client) {
      (toClient as Record<string, unknown>)[f] = hv[f];
      (clientAfter as Record<string, unknown>)[f] = hv[f];
    }
    for (const f of plan.writes.hub) {
      (toHub as Record<string, unknown>)[f] = cv[f];
      (hubAfter as Record<string, unknown>)[f] = cv[f];
    }
    if (Object.keys(toClient).length > 0) {
      ops.push({
        side: "client",
        step: "write.milestone.update",
        run: () => clientPort.updateMilestone(c.id, toClient),
      });
    }
    if (Object.keys(toHub).length > 0) {
      ops.push({
        side: "hub",
        step: "write.hub.milestone.update",
        run: () => hubPort.updateMilestone(h.id, toHub),
      });
    }
    if (plan.decisions.length > 0 || !snap) {
      save({
        ...mapping,
        lastHash: null,
        lastWrittenAt: now(),
        lastWrittenSide: Object.keys(toClient).length > 0 ? "client" : "hub",
        lastFields: { hub: hubAfter, client: clientAfter },
      });
    }
  }

  for (const c of client.milestones) {
    if (seenClient.has(c.id)) continue;
    const mapping = await store.findMappingByClientId(link.id, "milestone", c.id);
    if (mapping) {
      // The hub milestone is gone: mark the client copy, never delete it.
      if (mapping.lastHash === REMOVED_HASH) continue;
      ops.push({
        side: "client",
        step: "write.milestone.removed",
        run: () => clientPort.updateMilestone(c.id, { name: removedTitle(c.name) }),
      });
      save({ ...mapping, lastHash: REMOVED_HASH, lastWrittenAt: now(), lastWrittenSide: "client" });
      continue;
    }
    // A new client milestone goes to the hub.
    const v = milestoneValues(c);
    let createdId = "";
    ops.push({
      side: "hub",
      step: "write.hub.milestone.create",
      run: async () => {
        createdId = (await hubPort.createMilestone({ projectId: hub.id, ...v })).id;
      },
    });
    saves.push(() =>
      store.saveMapping({
        ...base(createdId, c.id),
        lastHash: null,
        lastWrittenSide: "hub",
        lastFields: { hub: v, client: v },
      }),
    );
  }
}
