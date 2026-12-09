/**
 * Queues client dashboard jobs (Markeye to Notion). Called after every Linear sync step of a link,
 * so anything that changes in Linear reaches Notion within seconds.
 *
 * Jobs are grouped in short time slots (one delivery id per slot), so ten quick edits of one issue
 * make one Notion write, and the dashboard summary is rebuilt at most once per slot, after the
 * cards. Nothing is queued when Notion is not configured.
 */

import type { SyncDeps } from "./sync-issue.js";

export const NOTION_ISSUE_JOB = "NotionSyncIssue";
export const NOTION_DASHBOARD_JOB = "NotionRefreshDashboard";
const ISSUE_SLOT_MS = 10_000;
const DASHBOARD_SLOT_MS = 20_000;

/** Queues the card of `hubIssueId` (when given) and the dashboard summary of the link. */
export async function queueNotion(
  deps: SyncDeps,
  linkId: string,
  hubIssueId?: string | null,
): Promise<void> {
  if (!deps.notion) return;
  const now = (deps.now ?? (() => new Date()))();
  const hubSlug = deps.registry.hub().slug;
  const slot = (ms: number) => Math.floor(now.getTime() / ms) + 1;
  if (hubIssueId) {
    const s = slot(ISSUE_SLOT_MS);
    await deps.store.enqueueJob(
      {
        deliveryId: `notion:issue:${linkId}:${hubIssueId}:${s}`,
        sourceSlug: hubSlug,
        type: NOTION_ISSUE_JOB,
        action: "update",
        payload: { linkId, hubIssueId },
      },
      new Date(s * ISSUE_SLOT_MS + 500),
    );
  }
  const d = slot(DASHBOARD_SLOT_MS);
  await deps.store.enqueueJob(
    {
      deliveryId: `notion:dashboard:${linkId}:${d}`,
      sourceSlug: hubSlug,
      type: NOTION_DASHBOARD_JOB,
      action: "update",
      payload: { linkId },
    },
    new Date(d * DASHBOARD_SLOT_MS + 2_000),
  );
}
