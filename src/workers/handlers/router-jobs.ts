/**
 * Lane 3 handlers (T13 to T15): jobs the router queues for itself from MCP tools.
 *
 * A change made through MCP is written by the router's own app user, so its webhook is skipped by
 * the echo guard. The tool therefore queues `RouterFollowUp`, which syncs that item to the linked
 * workspace. `RouterSyncProject` (from `resync`) syncs a link's project details and milestones.
 */

import { z } from "zod";
import { FOLLOW_UP_JOB, FollowUpPayload } from "../../actions/follow-up.js";
import { syncCommentBack, syncCommentOut } from "../../actions/sync-comment.js";
import { syncIssueBack, syncIssueOut } from "../../actions/sync-issue.js";
import { SYNC_PROJECT_JOB, syncProject } from "../../actions/sync-project.js";
import { syncRecentProjectUpdates } from "../../actions/sync-project-update.js";
import {
  type Handled,
  type RouterJobSpec,
  readJobPayload,
  type WorkerDeps,
} from "../job-handlers.js";

const skipped = (outcome: string): Handled => ({ status: "skipped", outcome });
const done = (outcome: string, writes: number): Handled => ({
  status: writes > 0 ? "done" : "skipped",
  outcome,
});

async function followUp(p: FollowUpPayload, jobId: string, deps: WorkerDeps): Promise<Handled> {
  const isHub = p.workspace === deps.registry.hub().slug;
  const port = deps.ports.forWorkspace(p.workspace);
  const linkFor = (projectId: string) =>
    isHub
      ? deps.store.findLiveLinkByHubProject(projectId)
      : deps.store.findLiveLinkByClientProject(p.workspace, projectId);

  if (p.kind === "project") {
    const link = await linkFor(p.id);
    if (link?.status !== "active") return skipped("not_linked");
    const r = await syncProject({ linkId: link.id, source: isHub ? "hub" : "client", jobId }, deps);
    return done(`project_${r.outcome}`, r.writes);
  }

  const issueId = p.kind === "issue" ? p.id : (await port.getComment(p.id))?.issueId;
  if (!issueId) return skipped("not_found");
  const issue = await port.getIssue(issueId);
  if (!issue?.projectId) return skipped("not_linked");
  const link = await linkFor(issue.projectId);
  if (link?.status !== "active") return skipped("not_linked");

  if (p.kind === "issue") {
    const r = isHub
      ? await syncIssueOut({ linkId: link.id, hubIssueId: issueId, jobId }, deps)
      : await syncIssueBack({ linkId: link.id, clientIssueId: issueId, jobId }, deps);
    return done(r.outcome, r.writes);
  }
  const r = isHub
    ? await syncCommentOut({ hubCommentId: p.id, hubIssueId: issueId, jobId }, deps)
    : await syncCommentBack(
        { linkId: link.id, clientCommentId: p.id, clientIssueId: issueId, jobId },
        deps,
      );
  return done(r.outcome, r.writes);
}

export const followUpHandler: RouterJobSpec = {
  kind: "router",
  type: FOLLOW_UP_JOB,
  handle: ({ job, deps }) =>
    followUp(readJobPayload(FollowUpPayload, job.payload, job.type), job.id, deps),
};

const SyncProjectPayload = z.object({ linkId: z.string().min(1) });

export const syncProjectJobHandler: RouterJobSpec = {
  kind: "router",
  type: SYNC_PROJECT_JOB,
  handle: async ({ job, deps }) => {
    const p = readJobPayload(SyncProjectPayload, job.payload, job.type);
    const r = await syncProject({ linkId: p.linkId, source: "hub", jobId: job.id }, deps);
    // Resync and the catch-up also bring the newest project updates (hub to client).
    const updateWrites = await syncRecentProjectUpdates(p.linkId, job.id, deps);
    return done(`project_${r.outcome}`, r.writes + updateWrites);
  },
};
