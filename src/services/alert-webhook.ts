/**
 * Alerts to a webhook URL (T17). Posts `{ "text": ... }`, the Slack incoming webhook format, to
 * `ALERT_WEBHOOK_URL`. No URL: a warning log line instead. A failed send is logged, never thrown,
 * and never logs the URL (it is a secret).
 */

import type { Alert, AlertPort } from "../adapters/alert-port.js";
import type { LogPort } from "../adapters/log-port.js";
import { createAlertThrottle, formatAlert } from "../domain/alerts.js";

export interface WebhookAlertOptions {
  url: string | null;
  log: LogPort;
  /** Link to the worker logs, put in every alert. */
  logUrl?: string | null;
  fetch?: typeof fetch;
  now?: () => Date;
  windowMs?: number;
}

export function createWebhookAlerts(options: WebhookAlertOptions): AlertPort {
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const throttle = createAlertThrottle(options.windowMs);
  const url = options.url?.trim() || null;
  return {
    async send(alert: Alert) {
      const fields = {
        workspace: alert.workspace,
        jobId: alert.jobId,
        errorClass: alert.errorClass,
      };
      if (!throttle.allow(alert, now())) {
        options.log.info("alert.throttled", fields);
        return;
      }
      if (!url) {
        options.log.warn("alert.not_configured", fields);
        return;
      }
      try {
        const res = await send(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: formatAlert(alert, options.logUrl ?? null) }),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) options.log.info("alert.sent", fields);
        else options.log.warn("alert.failed", { ...fields, status: res.status });
      } catch (err) {
        options.log.warn("alert.failed", {
          ...fields,
          errorName: err instanceof Error ? err.name : "unknown",
        });
      }
    },
  };
}
