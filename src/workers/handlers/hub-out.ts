/** Built in handlers for Phase 1: copy jobs and hub Issue, Comment and Project webhooks (T06 to T08). */

import { z } from "zod";
import { COPY_ISSUE_JOB, onHubProjectChanged } from "../../actions/link.js";
import { type CommentOutcome, syncCommentOut } from "../../actions/sync-comment.js";
import { type SyncOutcome, syncIssueOut } from "../../actions/sync-issue.js";
import { syncProject } from "../../actions/sync-project.js";
import {
  type Handled,
  type RouterJobSpec,
  readJobPayload,
  type WebhookHandlerSpec,
} from "../job-handlers.js";

const CopyPayload = z.object({ linkId: z.string().min(1), hubIssueId: z.string().min(1) });

const COMMENT_SKIPS: readonly CommentOutcome[] = [
  "unchanged",
  "skipped_client_origin",
  "skipped_hub_copy",
  "skipped_internal",
  "skipped_no_mirror",
  "skipped_not_linked",
];

const SKIPPED_OUTCOMES: readonly SyncOutcome[] = [
  "skipped_internal",
  "skipped_no_mirror",
  "skipped_not_linked",
  "unchanged",
];

function fromSync(outcome: SyncOutcome): Handled {
  return { status: SKIPPED_OUTCOMES.includes(outcome) ? "skipped" : "done", outcome };
}

export const copyIssueHandler: RouterJobSpec = {
  kind: "router",
  type: COPY_ISSUE_JOB,
  handle: async ({ job, deps }) => {
    const p = readJobPayload(CopyPayload, job.payload, job.type);
    return fromSync(
      (await syncIssueOut({ linkId: p.linkId, hubIssueId: p.hubIssueId, jobId: job.id }, deps))
        .outcome,
    );
  },
};

export const hubIssueHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "Issue",
  side: "hub",
  handle: async ({ job, payload, deps }) => {
    // An issue can leave one linked project and join another in one change: sync both links.
    const projectIds = [payload.data.projectId, payload.updatedFrom?.projectId].filter(
      (id, i, all): id is string => typeof id === "string" && id !== "" && all.indexOf(id) === i,
    );
    const outcomes: SyncOutcome[] = [];
    for (const projectId of projectIds) {
      const link = await deps.store.findLiveLinkByHubProject(projectId);
      if (!link) continue;
      outcomes.push(
        (await syncIssueOut({ linkId: link.id, hubIssueId: payload.data.id, jobId: job.id }, deps))
          .outcome,
      );
    }
    if (outcomes.length === 0) return { status: "skipped", outcome: "not_linked" };
    const done = outcomes.find((o) => !SKIPPED_OUTCOMES.includes(o));
    return done
      ? { status: "done", outcome: done }
      : { status: "skipped", outcome: outcomes[0] ?? "unchanged" };
  },
};

export const hubCommentHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "Comment",
  side: "hub",
  handle: async ({ job, payload, deps }) => {
    if (!payload.data.issueId) return { status: "skipped", outcome: "not_on_issue" };
    const r = await syncCommentOut(
      { hubCommentId: payload.data.id, hubIssueId: payload.data.issueId, jobId: job.id },
      deps,
    );
    return { status: COMMENT_SKIPS.includes(r.outcome) ? "skipped" : "done", outcome: r.outcome };
  },
};

export const hubProjectHandler: WebhookHandlerSpec = {
  kind: "webhook",
  type: "Project",
  side: "hub",
  handle: async ({ job, payload, deps }) => {
    const r = await onHubProjectChanged({ projectId: payload.data.id }, deps);
    if (r.outcome === "proposed") return { status: "done", outcome: r.outcome };
    // A linked project: its status, summary, body and milestones go to the client (T12).
    const link = await deps.store.findLiveLinkByHubProject(payload.data.id);
    if (link?.status === "active") {
      const p = await syncProject({ linkId: link.id, source: "hub", jobId: job.id }, deps);
      return {
        status: p.outcome === "updated" ? "done" : "skipped",
        outcome: `project_${p.outcome}`,
      };
    }
    return { status: "skipped", outcome: r.outcome };
  },
};
