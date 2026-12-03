/**
 * Runs the catch-up (T16) inside `router-worker` every 15 minutes, first one minute after start.
 * No separate Render service is needed. A failed run is logged and the loop goes on.
 */

import { RECONCILE_INTERVAL_MS, reconcileLinks } from "../actions/reconcile.js";
import type { WorkerDeps } from "./job-handlers.js";

export interface ReconcileLoopOptions {
  signal: AbortSignal;
  intervalMs?: number;
  firstDelayMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        done();
      },
      { once: true },
    );
  });

export async function runReconcileLoop(
  deps: WorkerDeps,
  options: ReconcileLoopOptions,
): Promise<void> {
  const sleep = options.sleep ?? abortableSleep;
  await sleep(options.firstDelayMs ?? 60_000, options.signal);
  while (!options.signal.aborted) {
    try {
      await reconcileLinks(deps);
    } catch (err) {
      deps.log.error("reconcile.failed", {
        errorName: err instanceof Error ? err.name : "unknown",
      });
    }
    await sleep(options.intervalMs ?? RECONCILE_INTERVAL_MS, options.signal);
  }
}
