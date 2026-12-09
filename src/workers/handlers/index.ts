/**
 * Every job handler the worker knows. A new job type is one module plus one import and one list
 * line in its lane section, so parallel lanes edit different lines.
 */

import type { JobHandlerSpec } from "../job-handlers.js";
// Lane 1 imports (T11, T12) below this line.
import { clientCommentHandler, clientIssueHandler } from "./client-back.js";
import {
  copyIssueHandler,
  hubCommentHandler,
  hubIssueHandler,
  hubProjectHandler,
} from "./hub-out.js";
// Lane 3 imports end.
// Lane 4 imports (T16 to T21) below this line.
// Lane 4 imports end.
import { notionDashboardHandler, notionIssueHandler } from "./notion.js";
// Lane 1 imports end.
// Lane 2 imports (T22, T23) below this line.
import { clientDocumentHandler, clientProjectHandler, hubDocumentHandler } from "./phase2.js";
import { hubProjectUpdateHandler } from "./project-updates.js";
// Lane 2 imports end.
// Lane 3 imports (T13 to T15) below this line.
import { followUpHandler, syncProjectJobHandler } from "./router-jobs.js";

export const JOB_HANDLERS: readonly JobHandlerSpec[] = [
  copyIssueHandler,
  hubIssueHandler,
  hubCommentHandler,
  hubProjectHandler,
  // Lane 1 (T11, T12) below this line.
  clientIssueHandler,
  clientCommentHandler,
  // Lane 1 end.
  // Lane 2 (T22, T23) below this line.
  clientProjectHandler,
  hubDocumentHandler,
  clientDocumentHandler,
  // Lane 2 end.
  // Lane 3 (T13 to T15) below this line.
  followUpHandler,
  syncProjectJobHandler,
  // Lane 3 end.
  // Lane 4 (T16 to T21) below this line.
  // Lane 4 end.
  // Project updates (2026-12-06).
  hubProjectUpdateHandler,
  // Client dashboards in Notion (2026-12-09).
  notionIssueHandler,
  notionDashboardHandler,
];
