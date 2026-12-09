/** Client dashboard jobs (Markeye to Notion): one card, or the dashboard summary of a link. */

import { z } from "zod";
import { NOTION_DASHBOARD_JOB, NOTION_ISSUE_JOB } from "../../actions/notion-queue.js";
import { refreshNotionDashboard, syncNotionIssue } from "../../actions/notion-sync.js";
import { type RouterJobSpec, readJobPayload } from "../job-handlers.js";

const IssuePayload = z.object({ linkId: z.string().min(1), hubIssueId: z.string().min(1) });
const DashboardPayload = z.object({ linkId: z.string().min(1) });

export const notionIssueHandler: RouterJobSpec = {
  kind: "router",
  type: NOTION_ISSUE_JOB,
  handle: async ({ job, deps }) => {
    const p = readJobPayload(IssuePayload, job.payload, job.type);
    const r = await syncNotionIssue({ ...p, jobId: job.id }, deps);
    return { status: r.writes > 0 ? "done" : "skipped", outcome: `notion_${r.outcome}` };
  },
};

export const notionDashboardHandler: RouterJobSpec = {
  kind: "router",
  type: NOTION_DASHBOARD_JOB,
  handle: async ({ job, deps }) => {
    const p = readJobPayload(DashboardPayload, job.payload, job.type);
    const r = await refreshNotionDashboard({ ...p, jobId: job.id }, deps);
    return { status: r.writes > 0 ? "done" : "skipped", outcome: `notion_${r.outcome}` };
  },
};
