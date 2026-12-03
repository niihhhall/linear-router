/** Lane 1 handlers (T11): client Issue and Comment webhooks come back to the hub (R12). */

import { type SyncOutcome, syncIssueBack } from "../../actions/sync-issue.js";
import type { WebhookHandlerSpec } from "../job-handlers.js";

const SKIPPED: readonly SyncOutcome[] = [
  "unchanged",
  "skipped_internal",
  "skipped_no_mirror",
  "skipped_not_linked",
];

export const clientIssueHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "Issue",
  side: "client",
  handle: async ({ job, payload, deps }) => {
    // An issue can leave the linked client project in this change: check the old project too.
    const projectIds = [payload.data.projectId, payload.updatedFrom?.projectId].filter(
      (id, i, all): id is string => typeof id === "string" && id !== "" && all.indexOf(id) === i,
    );
    for (const projectId of projectIds) {
      const link = await deps.store.findLiveLinkByClientProject(job.sourceSlug, projectId);
      if (!link) continue;
      const r = await syncIssueBack(
        { linkId: link.id, clientIssueId: payload.data.id, jobId: job.id },
        deps,
      );
      return { status: SKIPPED.includes(r.outcome) ? "skipped" : "done", outcome: r.outcome };
    }
    return { status: "skipped", outcome: "not_linked" };
  },
};
