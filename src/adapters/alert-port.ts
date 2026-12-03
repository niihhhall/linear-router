/** The interface the worker uses to raise an alert when a job fails for good (T17, R21). */

import type { Alert } from "../domain/alerts.js";

export type { Alert } from "../domain/alerts.js";

export interface AlertPort {
  /** Never throws: a failed send is logged, the worker goes on. */
  send(alert: Alert): Promise<void>;
}
