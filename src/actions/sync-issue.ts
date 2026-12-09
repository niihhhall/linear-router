/**
 * Issue sync both ways (R8, R10 to R14).
 *
 * Out (`syncIssueOut`): a hub issue is copied into its linked client project, or its mirror is
 * closed (Canceled plus one router comment) when it is internal, deleted, archived or moved out.
 * Back (`syncIssueBack`, T11): a client change to a mirrored issue goes to the hub issue; a client
 * delete, archive or move out closes the hub issue the same way. Nothing is ever deleted.
 *
 * Both ways share one core: title, description, priority, estimate, due date and state are two way
 * fields decided per field against the last synced snapshot of each side (newest `updatedAt` wins,
 * conflicts go to the sync log). Labels, assignee and parent are hub owned and go out only. Test
 * mode, the hub `Router Test` rule and the write caps are checked before the first write.
 */

import type { IssueUpdateInput, LinearPort, LinearPorts } from "../adapters/linear-port.js";
import type { LogPort } from "../adapters/log-port.js";
import type { NotionPort } from "../adapters/notion-port.js";
import type { EntityMapping, Link, StorePort } from "../adapters/store-port.js";
import { commitLinksToAdd } from "../domain/commit-links.js";
import { matchCycle } from "../domain/cycles.js";
import { matchesLastWrite } from "../domain/echo.js";
import { AuthError, GuardrailError, MappingError } from "../domain/errors.js";
import type { Guardrails } from "../domain/guardrails.js";
import { hasLabel } from "../domain/link-plan.js";
import {
  type ClientContext,
  cancelStateId,
  type HubIssue,
  type MappedIssue,
  mapIssue,
  mappedHash,
  pickState,
} from "../domain/mapping.js";
import type { Registry } from "../domain/registry.js";
import { relationsToAdd } from "../domain/relations.js";
import { assertNoDashes, cleanDashes } from "../domain/text.js";
import {
  type IssueFields,
  type IssueSnapshot,
  issueFields,
  parseSnapshot,
  planIssueSync,
  TWO_WAY_FIELDS,
  type TwoWayField,
} from "../domain/two-way.js";
import { checkWriteCaps } from "./caps.js";
import { linkTextFor } from "./link-text.js";
import { queueNotion } from "./notion-queue.js";

export interface SyncDeps {
  registry: Registry;
  ports: LinearPorts;
  store: StorePort;
  guardrails: Guardrails;
  log: LogPort;
  now?: () => Date;
  /** Client dashboards in Notion. Left out: Notion sync is off (no jobs are queued). */
  notion?: NotionDeps;
}

/** Notion target of the client dashboards: the port and the page the dashboards live under. */
export interface NotionDeps {
  port: NotionPort;
  parentPageId: string;
}

export interface SyncIssueInput {
  linkId: string;
  hubIssueId: string;
  /** The job that asked for this sync, for the sync log. */
  jobId?: string;
}

export interface SyncIssueBackInput {
  linkId: string;
  clientIssueId: string;
  jobId?: string;
}

export type SyncOutcome =
  | "created"
  | "updated"
  | "updated_hub"
  | "unchanged"
  | "canceled"
  | "closed_hub"
  | "skipped_internal"
  | "skipped_no_mirror"
  | "skipped_not_linked";

export interface SyncResult {
  outcome: SyncOutcome;
  writes: number;
  clientIssueId?: string;
}

/** Hash stored for a closed mirror, so it is closed once and opened again when shared again. */
export const CANCELED_HASH = "canceled";
/** Hash stored when the client removed its copy and the hub issue was closed (T11). */
export const HUB_CLOSED_HASH = "hub-closed";

function routerNote(text: string): string {
  const clean = cleanDashes(text);
  assertNoDashes(clean);
  return clean;
}

const NOTE_REMOVED = routerNote(
  "Workspace Router: this issue was removed from the shared project, so it is closed here.",
);
const NOTE_PRIVATE = routerNote(
  "Workspace Router: this issue is no longer shared with this workspace, so it is closed here.",
);
const noteClientRemoved = (clientSlug: string) =>
  routerNote(
    `Workspace Router: the client workspace "${clientSlug}" removed its copy of this issue, so it is closed here.`,
  );

interface Ctx {
  deps: SyncDeps;
  link: Link & { clientProjectId: string };
  hubPort: LinearPort;
  clientPort: LinearPort;
  jobId: string | null;
  now: () => Date;
}

function makeCtx(link: Link, deps: SyncDeps, jobId: string | undefined): Ctx | null {
  if (link.status !== "active" || link.clientProjectId === null) return null;
  return {
    deps,
    link: { ...link, clientProjectId: link.clientProjectId },
    hubPort: deps.ports.forWorkspace(deps.registry.hub().slug),
    clientPort: deps.ports.forWorkspace(link.clientSlug),
    jobId: jobId ?? null,
    now: deps.now ?? (() => new Date()),
  };
}

const logWrite = (c: Ctx, step: string) =>
  c.deps.store.appendLog({ jobId: c.jobId, linkId: c.link.id, step, result: "ok" });

const checkCaps = (c: Ctx, planned: number) =>
  checkWriteCaps(c.deps.store, c.deps.guardrails, c.link.clientSlug, planned, c.now());

/** Test mode hub rule (R19): a hub write must land in the hub project `Router Test`. */
async function assertHubWrite(c: Ctx): Promise<void> {
  const hubSlug = c.deps.registry.hub().slug;
  if (!c.deps.registry.isTestMode()) return;
  const project = await c.hubPort.getProject(c.link.hubProjectId);
  c.deps.registry.assertWriteAllowed(hubSlug, { hubProjectName: project?.name ?? null });
}

const isShared = (c: Ctx, i: HubIssue | null): i is HubIssue =>
  i !== null && !i.trashed && i.archivedAt === null && i.projectId === c.link.hubProjectId;

const stateOf = (ctx: ClientContext, stateId: string): { name: string; type: string } => {
  const s = ctx.states.find((x) => x.id === stateId);
  if (!s) throw new MappingError("a picked state is not in the team");
  return { name: s.name, type: s.type };
};

export async function syncIssueOut(input: SyncIssueInput, deps: SyncDeps): Promise<SyncResult> {
  const result = await syncIssueOutCore(input, deps);
  // Every hub issue change also reaches the client dashboard (Notion), internal ones as removed.
  if (result.outcome !== "skipped_not_linked") {
    await queueNotion(deps, input.linkId, input.hubIssueId);
  }
  const shared = ["created", "updated", "unchanged"].includes(result.outcome);
  if (shared && result.clientIssueId) {
    const added =
      (await copyCommitLinks(input, result.clientIssueId, deps)) +
      (await copyRelations(input, result.clientIssueId, deps));
    if (added > 0) {
      return {
        ...result,
        outcome: result.outcome === "unchanged" ? "updated" : result.outcome,
        writes: result.writes + added,
      };
    }
  }
  return result;
}

/**
 * Commit links (T21, R25): GitHub commit links of the client's listed hub repos go to the copy with
 * the client repo address, once each. PR links and other repos are never copied. No repos listed
 * for the client: nothing is read.
 */
async function copyCommitLinks(
  input: SyncIssueInput,
  clientIssueId: string,
  deps: SyncDeps,
): Promise<number> {
  const link = await deps.store.getLink(input.linkId);
  if (!link) return 0;
  const pairs = deps.registry.get(link.clientSlug).github ?? [];
  if (pairs.length === 0) return 0;
  const hubLinks = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .listIssueLinks(input.hubIssueId);
  if (commitLinksToAdd(hubLinks, [], pairs).length === 0) return 0;
  const clientPort = deps.ports.forWorkspace(link.clientSlug);
  const existing = (await clientPort.listIssueLinks(clientIssueId)).map((l) => l.url);
  const add = commitLinksToAdd(hubLinks, existing, pairs);
  if (add.length === 0) return 0;
  const now = deps.now ?? (() => new Date());
  await checkWriteCaps(deps.store, deps.guardrails, link.clientSlug, add.length, now());
  for (const l of add) {
    await clientPort.createIssueLink({ issueId: clientIssueId, url: l.url, title: l.title });
    await deps.store.appendLog({
      jobId: input.jobId ?? null,
      linkId: link.id,
      step: "write.link.create",
      result: "ok",
    });
  }
  deps.log.info("sync.commit_links", { linkId: link.id, clientIssueId, added: add.length });
  return add.length;
}

/**
 * Relations (blocks, related, duplicate), Markeye to client only: a hub relation between two
 * issues that both have a copy in this link is added to the copies, once (see domain/relations).
 * One hub read per issue; the client is read only when there is something to copy.
 */
async function copyRelations(
  input: SyncIssueInput,
  clientIssueId: string,
  deps: SyncDeps,
): Promise<number> {
  const link = await deps.store.getLink(input.linkId);
  if (!link) return 0;
  const hubRelations = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .listIssueRelations(input.hubIssueId);
  if (hubRelations.length === 0) return 0;
  const clientIdOf = new Map<string, string | null>();
  for (const r of hubRelations) {
    for (const hubId of [r.issueId, r.relatedIssueId]) {
      if (clientIdOf.has(hubId)) continue;
      const m = await deps.store.findMappingByHubId(link.id, "issue", hubId);
      // A canceled or closed mirror is no longer shared: no relations to it.
      const live = m && m.lastHash !== CANCELED_HASH && m.lastHash !== HUB_CLOSED_HASH;
      clientIdOf.set(hubId, live ? m.clientId : null);
    }
  }
  if (relationsToAdd(hubRelations, clientIdOf, []).length === 0) return 0;
  const clientPort = deps.ports.forWorkspace(link.clientSlug);
  const add = relationsToAdd(
    hubRelations,
    clientIdOf,
    await clientPort.listIssueRelations(clientIssueId),
  );
  if (add.length === 0) return 0;
  const now = deps.now ?? (() => new Date());
  await checkWriteCaps(deps.store, deps.guardrails, link.clientSlug, add.length, now());
  for (const r of add) {
    await clientPort.createIssueRelation(r);
    await deps.store.appendLog({
      jobId: input.jobId ?? null,
      linkId: link.id,
      step: "write.relation.create",
      result: "ok",
    });
  }
  deps.log.info("sync.relations", { linkId: link.id, clientIssueId, added: add.length });
  return add.length;
}

async function syncIssueOutCore(input: SyncIssueInput, deps: SyncDeps): Promise<SyncResult> {
  const link = await deps.store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  const c = makeCtx(link, deps, input.jobId);
  if (!c) return { outcome: "skipped_not_linked", writes: 0 };
  const { registry, store, guardrails, log } = deps;
  registry.assertWriteAllowed(link.clientSlug); // test mode before any read or write (R19)

  const issue = await c.hubPort.getIssue(input.hubIssueId);
  const mapping = await store.findMappingByHubId(link.id, "issue", input.hubIssueId);
  const fields = { linkId: link.id, hubIssueId: input.hubIssueId, client: link.clientSlug };
  const internal = issue !== null && hasLabel(issue.labelNames, guardrails.internalLabel);

  if (!isShared(c, issue) || internal) {
    if (!mapping) {
      return { outcome: internal ? "skipped_internal" : "skipped_no_mirror", writes: 0 };
    }
    if (mapping.lastHash === CANCELED_HASH || mapping.lastHash === HUB_CLOSED_HASH) {
      return { outcome: "unchanged", writes: 0 };
    }
    const ctx = await c.clientPort.getTeamContext(link.clientTeamId);
    const stateId = cancelStateId(ctx);
    await checkCaps(c, 2);
    await c.clientPort.updateIssue(mapping.clientId, { stateId });
    await logWrite(c, "write.issue.cancel");
    await c.clientPort.createComment({
      issueId: mapping.clientId,
      body: internal ? NOTE_PRIVATE : NOTE_REMOVED,
    });
    await logWrite(c, "write.comment.create");
    await store.saveMapping({
      ...mapping,
      lastHash: CANCELED_HASH,
      lastWrittenAt: c.now(),
      lastWrittenSide: "client",
    });
    log.info("sync.issue", {
      ...fields,
      clientIssueId: mapping.clientId,
      outcome: "canceled",
      writes: 2,
    });
    return { outcome: "canceled", writes: 2, clientIssueId: mapping.clientId };
  }

  // The client removed its copy and the hub issue was closed: never send it out again.
  if (mapping?.lastHash === HUB_CLOSED_HASH) {
    return { outcome: "unchanged", writes: 0, clientIssueId: mapping.clientId };
  }

  const ctx = await c.clientPort.getTeamContext(link.clientTeamId);
  const mapped = await mapFor(c, issue, ctx);
  if (mapping && matchesLastWrite(mapping, "client", mapped.hash)) {
    return { outcome: "unchanged", writes: 0, clientIssueId: mapping.clientId };
  }

  if (!mapping) {
    if (registry.isTestMode()) {
      const mirrored = await store.countMappings(link.id, "issue");
      if (mirrored >= guardrails.testMaxIssuesPerRun) {
        throw new GuardrailError(
          `a test run allows ${guardrails.testMaxIssuesPerRun} issues per link; this link has ${mirrored} (R19)`,
        );
      }
    }
    await checkCaps(c, mapped.missingLabels.length + 1);
    const { labelIds, hash: writtenHash } = await createMissingLabels(c, mapped);
    const created = await c.clientPort.createIssue({
      ...mapped.write,
      labelIds,
      teamId: link.clientTeamId,
      projectId: c.link.clientProjectId,
    });
    await logWrite(c, "write.issue.create");
    await store.saveMapping({
      linkId: link.id,
      entity: "issue",
      hubId: issue.id,
      clientId: created.id,
      lastHash: writtenHash,
      lastWrittenAt: c.now(),
      lastWrittenSide: "client",
      lastFields: snapshotOf(issueFields(issue), writtenClientFields(issue, mapped, ctx, null)),
    });
    const writes = mapped.missingLabels.length + 1;
    log.info("sync.issue", { ...fields, clientIssueId: created.id, outcome: "created", writes });
    return { outcome: "created", writes, clientIssueId: created.id };
  }

  const clientIssue = await c.clientPort.getIssue(mapping.clientId);
  return reconcile(c, mapping, issue, clientIssue, ctx, mapped, "hub");
}

/** A client change to a mirrored issue (T11, R12). */
export async function syncIssueBack(
  input: SyncIssueBackInput,
  deps: SyncDeps,
): Promise<SyncResult> {
  const result = await syncIssueBackCore(input, deps);
  // A client change written into the hub is a hub change too: refresh its dashboard card.
  if (result.writes > 0) {
    const m = await deps.store.findMappingByClientId(input.linkId, "issue", input.clientIssueId);
    await queueNotion(deps, input.linkId, m?.hubId);
  }
  return result;
}

async function syncIssueBackCore(input: SyncIssueBackInput, deps: SyncDeps): Promise<SyncResult> {
  const link = await deps.store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  const c = makeCtx(link, deps, input.jobId);
  if (!c) return { outcome: "skipped_not_linked", writes: 0 };
  const { store, guardrails, log } = deps;

  const mapping = await store.findMappingByClientId(link.id, "issue", input.clientIssueId);
  if (!mapping) return { outcome: "skipped_no_mirror", writes: 0 };
  if (mapping.lastHash === CANCELED_HASH || mapping.lastHash === HUB_CLOSED_HASH) {
    return { outcome: "unchanged", writes: 0, clientIssueId: mapping.clientId };
  }
  const hubIssue = await c.hubPort.getIssue(mapping.hubId);
  if (!isShared(c, hubIssue) || hasLabel(hubIssue.labelNames, guardrails.internalLabel)) {
    // The hub side closes the mirror on its own webhook; nothing goes back from a closed share.
    return { outcome: "skipped_no_mirror", writes: 0, clientIssueId: mapping.clientId };
  }

  const clientIssue = await c.clientPort.getIssue(input.clientIssueId);
  const removed =
    clientIssue === null ||
    clientIssue.trashed ||
    clientIssue.archivedAt !== null ||
    clientIssue.projectId !== c.link.clientProjectId;
  if (removed) {
    const hubCtx = await c.hubPort.getTeamContext(requireTeam(hubIssue));
    const stateId = cancelStateId(hubCtx);
    await assertHubWrite(c);
    await checkCaps(c, 2);
    await c.hubPort.updateIssue(hubIssue.id, { stateId });
    await logWrite(c, "write.hub.issue.cancel");
    await c.hubPort.createComment({
      issueId: hubIssue.id,
      body: noteClientRemoved(link.clientSlug),
    });
    await logWrite(c, "write.hub.comment.create");
    await store.saveMapping({
      ...mapping,
      lastHash: HUB_CLOSED_HASH,
      lastWrittenAt: c.now(),
      lastWrittenSide: "hub",
    });
    log.info("sync.issue_back", {
      linkId: link.id,
      clientIssueId: mapping.clientId,
      hubIssueId: hubIssue.id,
      outcome: "closed_hub",
      writes: 2,
    });
    return { outcome: "closed_hub", writes: 2, clientIssueId: mapping.clientId };
  }

  const ctx = await c.clientPort.getTeamContext(link.clientTeamId);
  const mapped = await mapFor(c, hubIssue, ctx);
  return reconcile(c, mapping, hubIssue, clientIssue, ctx, mapped, "client");
}

function requireTeam(issue: HubIssue): string {
  if (!issue.teamId) throw new MappingError("the hub issue has no team");
  return issue.teamId;
}

async function mapFor(c: Ctx, issue: HubIssue, ctx: ClientContext): Promise<MappedIssue> {
  const parentClientId = issue.parentId
    ? ((await c.deps.store.findMappingByHubId(c.link.id, "issue", issue.parentId))?.clientId ??
      null)
    : null;
  const cycleClientId = await clientCycleFor(c, issue);
  // Issue links in the description point to the client copies (or become plain identifiers).
  const description = await linkTextFor(issue.description, "hub", c.link, c.deps);
  return mapIssue({ ...issue, description }, ctx, {
    internalLabel: c.deps.guardrails.internalLabel,
    parentClientId,
    ...(cycleClientId !== undefined ? { cycleClientId } : {}),
  });
}

/**
 * The client team cycle for the hub issue's cycle (T23, R27). Null: the hub issue is in no cycle,
 * so the copy leaves its cycle. Undefined: leave the copy's cycle as it is (cycle unknown, client
 * team without cycles, or no matching client cycle). Not kept in the entity map: two hub cycles can
 * fall in one longer client cycle, and a client item maps to one hub item only.
 */
async function clientCycleFor(c: Ctx, issue: HubIssue): Promise<string | null | undefined> {
  if (issue.cycle === undefined) return undefined;
  if (issue.cycle === null) return null;
  const team = await c.clientPort.listTeamCycles(c.link.clientTeamId);
  if (!team.cyclesEnabled) return undefined;
  const match = matchCycle(issue.cycle, team.cycles);
  if (!match) {
    c.deps.log.info("sync.cycle_no_match", { linkId: c.link.id, hubCycleId: issue.cycle.id });
    return undefined;
  }
  return match.id;
}

/**
 * Creates the labels the client team does not have yet. A team can forbid label creation (Linear
 * answers Forbidden, an AuthError here): then the issue is copied without the missing labels,
 * instead of failing the whole copy. The skip is logged with a count, never the label names.
 */
async function createMissingLabels(
  c: Ctx,
  mapped: MappedIssue,
): Promise<{ labelIds: string[]; hash: string }> {
  const labelIds = [...mapped.write.labelIds];
  const unapplied: string[] = [];
  for (const name of mapped.missingLabels) {
    if (unapplied.length > 0) {
      unapplied.push(name); // the team forbids label creation: do not ask again for the next ones
      continue;
    }
    try {
      const label = await c.clientPort.createIssueLabel({ teamId: c.link.clientTeamId, name });
      labelIds.push(label.id);
      await logWrite(c, "write.label.create");
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      unapplied.push(name);
    }
  }
  const skipped = unapplied.length;
  // The copy lacks these labels: its saved hash says so, so it is written again later.
  const hash = skipped > 0 ? mappedHash(mapped, unapplied) : mapped.hash;
  if (skipped > 0) {
    await c.deps.store.appendLog({
      jobId: c.jobId,
      linkId: c.link.id,
      step: "skip.label.not_allowed",
      result: "skipped",
      errorClass: "AuthError",
    });
    c.deps.log.warn("sync.labels_not_allowed", {
      linkId: c.link.id,
      client: c.link.clientSlug,
      skipped,
    });
  }
  return { labelIds, hash };
}

const snapshotOf = (hub: IssueFields, client: IssueFields): Record<string, unknown> =>
  ({ hub, client }) satisfies IssueSnapshot;

/** Client side values after the router wrote `fields` (all when null) from the hub issue. */
function writtenClientFields(
  hub: HubIssue,
  mapped: MappedIssue,
  ctx: ClientContext,
  base: { fields: readonly TwoWayField[]; client: HubIssue } | null,
): IssueFields {
  const written: IssueFields = {
    title: hub.title,
    description: mapped.write.description,
    priority: hub.priority,
    estimate: ctx.usesEstimates ? hub.estimate : null,
    dueDate: hub.dueDate,
    state: stateOf(ctx, mapped.write.stateId),
  };
  if (!base) return written;
  const out = issueFields(base.client);
  for (const f of base.fields) {
    if (f === "estimate" && !ctx.usesEstimates) continue;
    (out as unknown as Record<string, unknown>)[f] = written[f];
  }
  return out;
}

/** The client input for the two way fields that go to the client. */
function clientInput(
  mapped: MappedIssue,
  fields: readonly TwoWayField[],
  ctx: ClientContext,
): IssueUpdateInput {
  const w = mapped.write;
  const input: IssueUpdateInput = {};
  for (const f of fields) {
    if (f === "title") input.title = w.title;
    else if (f === "description") input.description = w.description;
    else if (f === "priority") input.priority = w.priority;
    else if (f === "dueDate") input.dueDate = w.dueDate;
    else if (f === "state") input.stateId = w.stateId;
    else if (f === "estimate" && ctx.usesEstimates) input.estimate = w.estimate ?? null;
  }
  return input;
}

async function reconcile(
  c: Ctx,
  mapping: EntityMapping,
  hubIssue: HubIssue,
  clientIssue: HubIssue | null,
  ctx: ClientContext,
  mapped: MappedIssue,
  source: "hub" | "client",
): Promise<SyncResult> {
  const { store, log } = c.deps;
  // No client issue to compare with (only on the way out): write every field, as before T11.
  const plan = clientIssue
    ? planIssueSync(hubIssue, clientIssue, parseSnapshot(mapping.lastFields), source)
    : null;
  let toClient: readonly TwoWayField[] = plan ? plan.writes.client : TWO_WAY_FIELDS;
  const toHub: readonly TwoWayField[] = plan && clientIssue ? plan.writes.hub : [];
  // The copied text rules changed (issue links and ids): refresh a copy's description that the
  // client did not edit, even when the hub text did not change.
  const snap = parseSnapshot(mapping.lastFields);
  if (
    source === "hub" &&
    clientIssue &&
    snap &&
    !toClient.includes("description") &&
    !toHub.includes("description") &&
    clientIssue.description === snap.client.description &&
    mapped.write.description !== clientIssue.description
  ) {
    toClient = [...toClient, "description"];
  }

  const hubOwned = source === "hub";
  const input: IssueUpdateInput = clientInput(mapped, toClient, ctx);
  const writeClient = hubOwned || Object.keys(input).length > 0;

  // Hub input from the client values; a state is picked in the hub team.
  const hubInput: IssueUpdateInput = {};
  let hubState: { name: string; type: string } | null = null;
  if (clientIssue && toHub.length > 0) {
    const needsTeam = toHub.includes("state") || toHub.includes("estimate");
    const hubCtx = needsTeam ? await c.hubPort.getTeamContext(requireTeam(hubIssue)) : null;
    for (const f of toHub) {
      if (f === "title") hubInput.title = clientIssue.title;
      else if (f === "description")
        hubInput.description = await linkTextFor(clientIssue.description, "client", c.link, c.deps);
      else if (f === "priority") hubInput.priority = clientIssue.priority;
      else if (f === "dueDate") hubInput.dueDate = clientIssue.dueDate;
      else if (f === "estimate" && hubCtx?.usesEstimates) hubInput.estimate = clientIssue.estimate;
      else if (f === "state" && hubCtx) {
        hubInput.stateId = pickState(clientIssue.state, hubCtx.states);
        hubState = stateOf(hubCtx, hubInput.stateId);
      }
    }
  }
  const writeHub = Object.keys(hubInput).length > 0;

  if (plan?.conflict) {
    await store.appendLog({
      jobId: c.jobId,
      linkId: c.link.id,
      step: "conflict.issue",
      result: "conflict",
      conflict: plan.conflict,
    });
  }
  if (!writeClient && !writeHub) {
    log.info("sync.issue", {
      linkId: c.link.id,
      clientIssueId: mapping.clientId,
      source,
      outcome: "unchanged",
    });
    return { outcome: "unchanged", writes: 0, clientIssueId: mapping.clientId };
  }

  const labels = writeClient && hubOwned ? mapped.missingLabels.length : 0;
  const planned = labels + (writeClient ? 1 : 0) + (writeHub ? 1 : 0);
  if (writeHub) await assertHubWrite(c);
  await checkCaps(c, planned);

  // The hash of what the copy holds. Labels are written only on the way out; otherwise the copy is
  // known to match only when it already did.
  let writtenHash: string | null = mapping.lastHash === mapped.hash ? mapped.hash : null;
  if (writeClient) {
    if (hubOwned) {
      const labelled = await createMissingLabels(c, mapped);
      input.labelIds = labelled.labelIds;
      writtenHash = labelled.hash;
      input.assigneeId = mapped.write.assigneeId;
      input.parentId = mapped.write.parentId;
      if (mapped.write.cycleId !== undefined) input.cycleId = mapped.write.cycleId;
    }
    await c.clientPort.updateIssue(mapping.clientId, input);
    await logWrite(c, "write.issue.update");
  }
  if (writeHub) {
    await c.hubPort.updateIssue(hubIssue.id, hubInput);
    await logWrite(c, "write.hub.issue.update");
  }

  const hubAfter = issueFields(hubIssue);
  if (clientIssue) {
    for (const f of toHub) {
      if (f === "state") {
        if (hubState) hubAfter.state = hubState;
      } else if (f === "description" && "description" in hubInput) {
        // What the hub now holds: the client text with its links rewritten.
        hubAfter.description = hubInput.description ?? null;
      } else if (f in hubInput) {
        (hubAfter as unknown as Record<string, unknown>)[f] = issueFields(clientIssue)[f];
      }
    }
  }
  const clientAfter = writtenClientFields(
    hubIssue,
    mapped,
    ctx,
    clientIssue ? { fields: toClient, client: clientIssue } : null,
  );
  await store.saveMapping({
    ...mapping,
    // After a hub write the hub content changed, and a copy whose description is not what the hub
    // would write (a client edit on its way back) is not up to date: the next way out compares
    // fields again instead of skipping on the hash.
    lastHash: writeHub || clientAfter.description !== mapped.write.description ? null : writtenHash,
    lastWrittenAt: c.now(),
    lastWrittenSide: writeClient ? "client" : "hub",
    lastFields: snapshotOf(hubAfter, clientAfter),
  });

  const outcome: SyncOutcome = writeHub && !writeClient ? "updated_hub" : "updated";
  log.info(source === "hub" ? "sync.issue" : "sync.issue_back", {
    linkId: c.link.id,
    hubIssueId: hubIssue.id,
    client: c.link.clientSlug,
    clientIssueId: mapping.clientId,
    outcome,
    writes: planned,
    conflict: plan?.conflict ? plan.conflict.fields.length : 0,
  });
  return { outcome, writes: planned, clientIssueId: mapping.clientId };
}
