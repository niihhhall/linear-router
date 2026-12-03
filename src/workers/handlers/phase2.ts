/** Lane handlers for T12 (client Project webhooks) and T22 (Document webhooks from both sides). */

import { syncDocument } from "../../actions/sync-document.js";
import { syncProject } from "../../actions/sync-project.js";
import type { WebhookHandlerSpec } from "../job-handlers.js";

export const clientProjectHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "Project",
  side: "client",
  handle: async ({ job, payload, deps }) => {
    const link = await deps.store.findLiveLinkByClientProject(job.sourceSlug, payload.data.id);
    if (!link) return { status: "skipped", outcome: "not_linked" };
    const p = await syncProject({ linkId: link.id, source: "client", jobId: job.id }, deps);
    return {
      status: p.outcome === "updated" ? "done" : "skipped",
      outcome: `project_${p.outcome}`,
    };
  },
};

const documentHandler = (side: "hub" | "client"): WebhookHandlerSpec => ({
  kind: "webhook",
  type: "Document",
  side,
  handle: async ({ job, payload, deps }) => {
    // A document can leave a linked project in this change: check the old project too.
    const projectIds = [payload.data.projectId, payload.updatedFrom?.projectId].filter(
      (id, i, all): id is string => typeof id === "string" && id !== "" && all.indexOf(id) === i,
    );
    for (const projectId of projectIds) {
      const link =
        side === "hub"
          ? await deps.store.findLiveLinkByHubProject(projectId)
          : await deps.store.findLiveLinkByClientProject(job.sourceSlug, projectId);
      if (link?.status !== "active") continue;
      const r = await syncDocument(
        { linkId: link.id, source: side, documentId: payload.data.id, jobId: job.id },
        deps,
      );
      return { status: r.writes > 0 ? "done" : "skipped", outcome: r.outcome };
    }
    return { status: "skipped", outcome: "not_linked" };
  },
});

export const hubDocumentHandler = documentHandler("hub");
export const clientDocumentHandler = documentHandler("client");
