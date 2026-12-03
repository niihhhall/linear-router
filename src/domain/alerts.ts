/**
 * Alert text and throttle (T17, R21). Pure.
 *
 * The text names the workspace, link, job, error class, the one fix line and the log link. It is
 * router text, so it passes `cleanDashes` and `assertNoDashes`. At most one alert per workspace and
 * error class per window, so a broken key does not send one alert per job.
 */

import { type ErrorCode, FIX_LINES } from "./errors.js";
import { assertNoDashes, cleanDashes } from "./text.js";

/** Ids and codes only, never issue text, comment text or keys (tech rule 8). */
export interface Alert {
  /** The workspace the job came from. */
  workspace: string;
  linkId: string | null;
  jobId: string;
  jobType: string;
  errorClass: ErrorCode;
  attempts: number;
}

export const ALERT_WINDOW_MS = 15 * 60 * 1000;

export function formatAlert(alert: Alert, logUrl: string | null): string {
  const lines = [
    `Workspace Router: a ${alert.jobType} job failed for good (${alert.errorClass}).`,
    `Workspace: ${alert.workspace}`,
    `Link: ${alert.linkId ?? "none"}`,
    `Job: ${alert.jobId} (tries: ${alert.attempts})`,
    `Fix: ${FIX_LINES[alert.errorClass]}`,
    `Log: ${logUrl ?? "Render dashboard, router-worker, Logs"}`,
  ];
  const text = cleanDashes(lines.join("\n"));
  assertNoDashes(text);
  return text;
}

/** Remembers the last alert per workspace and error class. */
export function createAlertThrottle(windowMs = ALERT_WINDOW_MS) {
  const last = new Map<string, number>();
  return {
    /** True when this alert may be sent now; then it counts as sent. */
    allow(alert: Pick<Alert, "workspace" | "errorClass">, now: Date): boolean {
      const key = `${alert.workspace}:${alert.errorClass}`;
      const at = last.get(key);
      if (at !== undefined && now.getTime() - at < windowMs) return false;
      last.set(key, now.getTime());
      return true;
    },
  };
}
