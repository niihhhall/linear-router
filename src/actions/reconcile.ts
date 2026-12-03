/**
 * Catch-up (T16, R20): finds changes no webhook delivered and queues their sync.
 *
 * For each active link, both projects' issues are listed. An issue changed since that side's cursor
 * (minus a small overlap) gets a sync job: a copy job for a hub issue, a follow up job for a client
 * issue. Delivery ids name the issue and its `updatedAt`, so one change is queued once. The first run
 * of a link only sets the cursors (no flood of old changes). Each run also queues one project details
 * job per link. A link that fails is logged with its error class and the run goes on.
 *
 * The sync jobs themselves keep every rule (caps, test mode, privacy, conflict rule); a change the
 * router made itself comes back as "unchanged" and writes nothing.
 */

import type { LinearPort } from "../adapters/linear-port.js";
import type { Link, Side } from "../adapters/store-port.js";
import { RouterError } from "../domain/errors.js";
import { FOLLOW_UP_JOB } from "./follow-up.js";
import { COPY_ISSUE_JOB } from "./link.js";
import type { SyncDeps } from "./sync-issue.js";
import { SYNC_PROJECT_JOB } from "./sync-project.js";

export const RECONCILE_INTERVAL_MS = 15 * 60 * 1000;
export const RECONCILE_OVERLAP_MS = 2 * 60 * 1000;
/** Most sync jobs one side of one link may queue per run; the rest wait for the next run. */
export const RECONCILE_MAX_PER_SIDE = 200;

export interface ReconcileResult {
  links: number;
  queued: number;
  failedLinks: number;
}

export async function reconcileLinks(deps: SyncDeps): Promise<ReconcileResult> {
  const { registry, ports, store, log } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const hubSlug = registry.hub().slug;
  const links = (await store.listLinks()).filter(
    (l): l is Link & { clientProjectId: string } =>
      l.status === "active" && l.clientProjectId !== null,
  );
  let queued = 0;
  let failedLinks = 0;
  for (const link of links) {
    try {
      queued += await reconcileSide(link, "hub", ports.forWorkspace(hubSlug), deps, now);
      queued += await reconcileSide(link, "client", ports.forWorkspace(link.clientSlug), deps, now);
      const slot = Math.floor(now.getTime() / RECONCILE_INTERVAL_MS);
      const r = await store.enqueueJob(
        {
          deliveryId: `reconcile:${link.id}:project:${slot}`,
          sourceSlug: hubSlug,
          type: SYNC_PROJECT_JOB,
          action: "update",
          payload: { linkId: link.id },
        },
        now,
      );
      if (!r.duplicate) queued += 1;
    } catch (err) {
      failedLinks += 1;
      log.warn("reconcile.link_failed", {
        linkId: link.id,
        client: link.clientSlug,
        errorClass:
          err instanceof RouterError ? err.code : err instanceof Error ? err.name : "unknown",
      });
    }
  }
  log.info("reconcile.done", { links: links.length, queued, failedLinks });
  return { links: links.length, queued, failedLinks };
}

async function reconcileSide(
  link: Link & { clientProjectId: string },
  side: Side,
  port: LinearPort,
  deps: SyncDeps,
  now: Date,
): Promise<number> {
  const { store, registry } = deps;
  const projectId = side === "hub" ? link.hubProjectId : link.clientProjectId;
  const issues = await port.listProjectIssues(projectId);
  const cursor = await store.getCursor(link.id, side);
  const newest = issues.reduce<number>((max, i) => Math.max(max, Date.parse(i.updatedAt) || 0), 0);
  if (cursor === null) {
    // First run for this link: start from now, queue nothing old.
    await store.setCursor(
      link.id,
      side,
      new Date(Math.max(newest, now.getTime() - RECONCILE_OVERLAP_MS)),
    );
    return 0;
  }
  const since = cursor.getTime() - RECONCILE_OVERLAP_MS;
  const changed = issues
    .filter((i) => Date.parse(i.updatedAt) > since)
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    .slice(0, RECONCILE_MAX_PER_SIDE);
  let queued = 0;
  for (const issue of changed) {
    const r = await store.enqueueJob(
      side === "hub"
        ? {
            deliveryId: `reconcile:${link.id}:hub:${issue.id}:${issue.updatedAt}`,
            sourceSlug: registry.hub().slug,
            type: COPY_ISSUE_JOB,
            action: "update",
            payload: { linkId: link.id, hubIssueId: issue.id },
          }
        : {
            deliveryId: `reconcile:${link.id}:client:${issue.id}:${issue.updatedAt}`,
            sourceSlug: registry.hub().slug,
            type: FOLLOW_UP_JOB,
            action: "update",
            payload: { kind: "issue", workspace: link.clientSlug, id: issue.id },
          },
      now,
    );
    if (!r.duplicate) queued += 1;
  }
  const last = changed.at(-1);
  const advanceTo = last ? Date.parse(last.updatedAt) : newest;
  if (advanceTo > cursor.getTime()) await store.setCursor(link.id, side, new Date(advanceTo));
  return queued;
}
