/**
 * The worker: claims jobs from the store and runs them (T07). All Linear writes happen here (tech
 * rule 5).
 *
 * Jobs: `RouterCopyIssue` (from a confirmed link), hub `Issue` webhooks (create, update, remove, and
 * a move between projects), hub `Project` webhooks (the `client:<slug>` label trigger). Client side
 * webhooks without a registered handler are skipped. Hub `Comment` webhooks copy or hide comments (T08).
 * Dispatch goes through `handlers/index.ts`. A webhook made by the router's own app user is skipped
 * (echo guard, R13).
 *
 * Errors: a rate limit or a Linear error is tried again after 1, 5 and 15 minutes, then the job
 * fails. Config, auth, mapping and guardrail errors fail at once. Every result goes to the sync log.
 */

import type { Job, Side } from "../adapters/store-port.js";
import { isRouterActor } from "../domain/echo.js";
import { type ErrorCode, LinearError, RateLimitError, RouterError } from "../domain/errors.js";
import { JOB_HANDLERS } from "./handlers/index.js";
import {
  createJobHandlers,
  type Handled,
  readJobPayload,
  WebhookJobPayload,
  type WorkerDeps,
} from "./job-handlers.js";

export type { WorkerDeps } from "./job-handlers.js";

/** Waits before try 2, 3 and 4. After the last one the job fails. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 300_000, 900_000];

export type JobResult =
  | { jobId: string; type: string; status: "done" | "skipped"; outcome: string }
  | { jobId: string; type: string; status: "retry" | "failed"; errorClass: ErrorCode };

const BUILT_IN = createJobHandlers(JOB_HANDLERS);

/**
 * Dispatch through the handler registry: router jobs by type; webhooks by type and source side.
 * An unregistered client webhook is skipped as `client_side_later`, an unregistered hub one as
 * `not_handled`. A webhook made by the router's own app user in its workspace is skipped (R13).
 */
async function handle(job: Job, deps: WorkerDeps): Promise<Handled> {
  const handlers = deps.handlers ?? BUILT_IN;
  const routerJob = handlers.routerJob(job.type);
  if (routerJob) return routerJob.handle({ job, deps });
  const side: Side = job.sourceSlug === deps.registry.hub().slug ? "hub" : "client";
  const spec = handlers.webhook(job.type, side);
  if (!spec) {
    return { status: "skipped", outcome: side === "client" ? "client_side_later" : "not_handled" };
  }
  const payload = readJobPayload(WebhookJobPayload, job.payload, job.type);
  const source = await deps.store.getWorkspace(job.sourceSlug);
  if (isRouterActor(payload.actor?.id, source?.routerUserId)) {
    return { status: "skipped", outcome: "echo" };
  }
  return spec.handle({ job, payload, side, deps });
}

const stepOf = (type: string) =>
  `job.${type.replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "unknown"}`.slice(0, 64);

/** Claims one ready job and runs it. Returns null when no job is ready. */
export async function processNextJob(deps: WorkerDeps): Promise<JobResult | null> {
  const now = deps.now ?? (() => new Date());
  const job = await deps.store.claimJob(now());
  if (!job) return null;
  const step = stepOf(job.type);
  const fields = { jobId: job.id, type: job.type, source: job.sourceSlug, attempt: job.attempts };

  try {
    const handled = await handle(job, deps);
    await deps.store.completeJob(job.id, handled.status);
    await deps.store.appendLog({
      jobId: job.id,
      step,
      result: handled.status === "done" ? "ok" : "skipped",
    });
    deps.log.info("job.finished", { ...fields, status: handled.status, outcome: handled.outcome });
    return { jobId: job.id, type: job.type, ...handled };
  } catch (err) {
    // Unknown errors (for example the database for a moment) are tried again like a Linear error.
    const errorClass: ErrorCode = err instanceof RouterError ? err.code : "LinearError";
    const retryable =
      !(err instanceof RouterError) || err instanceof RateLimitError || err instanceof LinearError;
    const delay = RETRY_DELAYS_MS[job.attempts - 1];
    await deps.store.appendLog({ jobId: job.id, step, result: "failed", errorClass });
    if (retryable && delay !== undefined) {
      await deps.store.retryJob(job.id, errorClass, new Date(now().getTime() + delay));
      deps.log.warn("job.retry", { ...fields, errorClass, retryInMs: delay });
      return { jobId: job.id, type: job.type, status: "retry", errorClass };
    }
    await deps.store.failJob(job.id, errorClass);
    deps.log.error("job.failed", {
      ...fields,
      errorClass,
      errorName: err instanceof Error ? err.name : "unknown",
      // Router error messages hold ids, slugs and step names only (tech rule 8).
      message: err instanceof RouterError ? err.message.slice(0, 300) : null,
    });
    // R21: one alert per job that failed for good (the alert service throttles repeats).
    const payload = job.payload as { linkId?: unknown } | null;
    await deps.alerts?.send({
      workspace: job.sourceSlug,
      linkId: typeof payload?.linkId === "string" ? payload.linkId : null,
      jobId: job.id,
      jobType: job.type,
      errorClass,
      attempts: job.attempts,
    });
    return { jobId: job.id, type: job.type, status: "failed", errorClass };
  }
}

export interface RunOptions {
  signal: AbortSignal;
  /** Wait between polls when no job is ready. Default 2 seconds. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Runs jobs one at a time until the signal stops it. A store failure waits and tries again. */
export async function runWorker(deps: WorkerDeps, options: RunOptions): Promise<void> {
  const pollMs = options.pollMs ?? 2000;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  while (!options.signal.aborted) {
    let ran = false;
    try {
      ran = (await processNextJob(deps)) !== null;
    } catch (err) {
      deps.log.error("worker.poll_failed", {
        errorName: err instanceof Error ? err.name : "unknown",
      });
      await sleep(pollMs * 5);
      continue;
    }
    if (!ran) await sleep(pollMs);
  }
}
