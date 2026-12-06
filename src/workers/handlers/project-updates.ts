/** Hub ProjectUpdate webhooks: project updates are copied hub to client only (2026-12-06). */

import { syncProjectUpdateOut } from "../../actions/sync-project-update.js";
import type { WebhookHandlerSpec } from "../job-handlers.js";

export const hubProjectUpdateHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "ProjectUpdate",
  side: "hub",
  handle: async ({ job, payload, deps }) => {
    const projectId =
      payload.data.projectId ??
      (await deps.ports.forWorkspace(job.sourceSlug).getProjectUpdate(payload.data.id))?.projectId;
    if (!projectId) return { status: "skipped", outcome: "not_linked" };
    const link = await deps.store.findLiveLinkByHubProject(projectId);
    if (link?.status !== "active") return { status: "skipped", outcome: "not_linked" };
    const r = await syncProjectUpdateOut(
      { linkId: link.id, hubUpdateId: payload.data.id, jobId: job.id },
      deps,
    );
    return { status: r.writes > 0 ? "done" : "skipped", outcome: `project_update_${r.outcome}` };
  },
};
