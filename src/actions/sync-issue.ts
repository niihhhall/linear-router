/**
 * Copy one hub issue into its linked client project (R8), or close the mirror (R10, R11).
 *
 * Shared issues are created or updated with the field mapping; an unchanged issue (same hash) is
 * never written again. An internal, deleted, archived or moved out issue closes its mirror: state
 * Canceled plus one router comment. Nothing is ever deleted. Test mode and the write caps are
 * checked before the first write (R18, R19). Every write goes to the sync log.
 */

import type { LinearPorts } from "../adapters/linear-port.js";
import type { LogPort } from "../adapters/log-port.js";
import type { EntityMapping, StorePort } from "../adapters/store-port.js";
import { GuardrailError } from "../domain/errors.js";
import type { Guardrails } from "../domain/guardrails.js";
import { hasLabel } from "../domain/link-plan.js";
import { cancelStateId, type HubIssue, mapIssue } from "../domain/mapping.js";
import type { Registry } from "../domain/registry.js";
import { assertNoDashes, cleanDashes } from "../domain/text.js";

export interface SyncDeps {
  registry: Registry;
  ports: LinearPorts;
  store: StorePort;
  guardrails: Guardrails;
  log: LogPort;
  now?: () => Date;
}

export interface SyncIssueInput {
  linkId: string;
  hubIssueId: string;
  /** The job that asked for this sync, for the sync log. */
  jobId?: string;
}

export type SyncOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "canceled"
  | "skipped_internal"
  | "skipped_no_mirror"
  | "skipped_not_linked";

export interface SyncResult {
  outcome: SyncOutcome;
  writes: number;
  clientIssueId?: string;
}

/** Hash stored for a closed mirror, so it is closed once and opened again when shared again. */
const CANCELED_HASH = "canceled";

const HOUR_MS = 60 * 60 * 1000;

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

export async function syncIssueOut(input: SyncIssueInput, deps: SyncDeps): Promise<SyncResult> {
  const { registry, ports, store, guardrails, log } = deps;
  const now = deps.now ?? (() => new Date());

  const link = await store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  if (link.status !== "active" || link.clientProjectId === null) {
    return { outcome: "skipped_not_linked", writes: 0 };
  }
  registry.assertWriteAllowed(link.clientSlug); // test mode before any read or write (R19)

  const hubPort = ports.forWorkspace(registry.hub().slug);
  const clientPort = ports.forWorkspace(link.clientSlug);
  const issue = await hubPort.getIssue(input.hubIssueId);
  const mapping = await store.findMappingByHubId(link.id, "issue", input.hubIssueId);

  const fields = { linkId: link.id, hubIssueId: input.hubIssueId, client: link.clientSlug };
  const logWrite = (step: string) =>
    store.appendLog({ jobId: input.jobId ?? null, linkId: link.id, step, result: "ok" });

  const checkCaps = async (planned: number) => {
    if (planned > guardrails.maxWritesPerJob) {
      throw new GuardrailError(
        `this sync needs ${planned} writes, over the write cap of ${guardrails.maxWritesPerJob} per job (R18)`,
      );
    }
    const lastHour = await store.countWrites(link.clientSlug, new Date(now().getTime() - HOUR_MS));
    if (lastHour + planned > guardrails.maxWritesPerHourPerWorkspace) {
      throw new GuardrailError(
        `workspace "${link.clientSlug}" would pass ${guardrails.maxWritesPerHourPerWorkspace} writes per hour (R18)`,
      );
    }
  };

  const shared = (i: HubIssue | null): i is HubIssue =>
    i !== null && !i.trashed && i.archivedAt === null && i.projectId === link.hubProjectId;
  const internal = issue !== null && hasLabel(issue.labelNames, guardrails.internalLabel);

  if (!shared(issue) || internal) {
    if (!mapping) {
      return { outcome: internal ? "skipped_internal" : "skipped_no_mirror", writes: 0 };
    }
    if (mapping.lastHash === CANCELED_HASH) return { outcome: "unchanged", writes: 0 };
    const ctx = await clientPort.getTeamContext(link.clientTeamId);
    const stateId = cancelStateId(ctx);
    await checkCaps(2);
    await clientPort.updateIssue(mapping.clientId, { stateId });
    await logWrite("write.issue.cancel");
    await clientPort.createComment({
      issueId: mapping.clientId,
      body: internal ? NOTE_PRIVATE : NOTE_REMOVED,
    });
    await logWrite("write.comment.create");
    await saveMirror(store, mapping, CANCELED_HASH, now());
    log.info("sync.issue", {
      ...fields,
      clientIssueId: mapping.clientId,
      outcome: "canceled",
      writes: 2,
    });
    return { outcome: "canceled", writes: 2, clientIssueId: mapping.clientId };
  }

  const ctx = await clientPort.getTeamContext(link.clientTeamId);
  const parentClientId = issue.parentId
    ? ((await store.findMappingByHubId(link.id, "issue", issue.parentId))?.clientId ?? null)
    : null;
  const mapped = mapIssue(issue, ctx, { internalLabel: guardrails.internalLabel, parentClientId });

  if (mapping && mapping.lastHash === mapped.hash) {
    return { outcome: "unchanged", writes: 0, clientIssueId: mapping.clientId };
  }

  if (!mapping && registry.isTestMode()) {
    const mirrored = await store.countMappings(link.id, "issue");
    if (mirrored >= guardrails.testMaxIssuesPerRun) {
      throw new GuardrailError(
        `a test run allows ${guardrails.testMaxIssuesPerRun} issues per link; this link has ${mirrored} (R19)`,
      );
    }
  }
  await checkCaps(mapped.missingLabels.length + 1);

  const labelIds = [...mapped.write.labelIds];
  for (const name of mapped.missingLabels) {
    const label = await clientPort.createIssueLabel({ teamId: link.clientTeamId, name });
    labelIds.push(label.id);
    await logWrite("write.label.create");
  }
  const write = { ...mapped.write, labelIds };

  let clientIssueId: string;
  let outcome: SyncOutcome;
  if (mapping) {
    await clientPort.updateIssue(mapping.clientId, write);
    await logWrite("write.issue.update");
    clientIssueId = mapping.clientId;
    outcome = "updated";
  } else {
    const created = await clientPort.createIssue({
      ...write,
      teamId: link.clientTeamId,
      projectId: link.clientProjectId,
    });
    await logWrite("write.issue.create");
    clientIssueId = created.id;
    outcome = "created";
  }

  await store.saveMapping({
    linkId: link.id,
    entity: "issue",
    hubId: issue.id,
    clientId: clientIssueId,
    lastHash: mapped.hash,
    lastWrittenAt: now(),
    lastWrittenSide: "client",
  });
  const writes = mapped.missingLabels.length + 1;
  log.info("sync.issue", { ...fields, clientIssueId, outcome, writes });
  return { outcome, writes, clientIssueId };
}

async function saveMirror(
  store: StorePort,
  mapping: EntityMapping,
  hash: string,
  at: Date,
): Promise<void> {
  await store.saveMapping({
    ...mapping,
    lastHash: hash,
    lastWrittenAt: at,
    lastWrittenSide: "client",
  });
}
