/**
 * The worker: claims jobs from the store and runs them (T07). All Linear writes happen here (tech
 * rule 5).
 *
 * Jobs: `RouterCopyIssue` (from a confirmed link), hub `Issue` webhooks (create, update, remove, and
 * a move between projects), hub `Project` webhooks (the `client:<slug>` label trigger). Client side
 * webhooks are skipped until T11. Hub `Comment` webhooks copy or hide comments (T08). A hub webhook made by the router's own app
 * user is skipped (echo guard, R13).
 *
 * Errors: a rate limit or a Linear error is tried again after 1, 5 and 15 minutes, then the job
 * fails. Config, auth, mapping and guardrail errors fail at once. Every result goes to the sync log.
 */

import { z } from "zod";
import { COPY_ISSUE_JOB, type LinkDeps, onHubProjectChanged } from "../actions/link.js";
import { type CommentOutcome, syncCommentOut } from "../actions/sync-comment.js";
import { type SyncDeps, type SyncOutcome, syncIssueOut } from "../actions/sync-issue.js";
import type { Job } from "../adapters/store-port.js";
import {
  type ErrorCode,
  GuardrailError,
  LinearError,
  RateLimitError,
  RouterError,
} from "../domain/errors.js";

export type WorkerDeps = SyncDeps & LinkDeps;

/** Waits before try 2, 3 and 4. After the last one the job fails. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 300_000, 900_000];

export type JobResult =
  | { jobId: string; type: string; status: "done" | "skipped"; outcome: string }
  | { jobId: string; type: string; status: "retry" | "failed"; errorClass: ErrorCode };

interface Handled {
  status: "done" | "skipped";
  outcome: string;
}

const CopyPayload = z.object({ linkId: z.string().min(1), hubIssueId: z.string().min(1) });

const WebhookPayload = z.object({
  actor: z.object({ id: z.string() }).passthrough().nullish(),
  data: z
    .object({
      id: z.string().min(1),
      projectId: z.string().nullish(),
      issueId: z.string().nullish(),
    })
    .passthrough(),
  updatedFrom: z.object({ projectId: z.string().nullish() }).passthrough().nullish(),
});

const COMMENT_SKIPS: readonly CommentOutcome[] = [
  "unchanged",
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

function read<T>(schema: z.ZodType<T>, payload: unknown, type: string): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success)
    throw new GuardrailError(`a ${type} job has a payload the worker cannot read`);
  return parsed.data;
}

function fromSync(outcome: SyncOutcome): Handled {
  return { status: SKIPPED_OUTCOMES.includes(outcome) ? "skipped" : "done", outcome };
}

async function handle(job: Job, deps: WorkerDeps): Promise<Handled> {
  const hubSlug = deps.registry.hub().slug;

  if (job.type === COPY_ISSUE_JOB) {
    const p = read(CopyPayload, job.payload, job.type);
    return fromSync(
      (await syncIssueOut({ linkId: p.linkId, hubIssueId: p.hubIssueId, jobId: job.id }, deps))
        .outcome,
    );
  }

  if (job.sourceSlug !== hubSlug) return { status: "skipped", outcome: "client_side_later" };

  if (job.type !== "Issue" && job.type !== "Project" && job.type !== "Comment") {
    return { status: "skipped", outcome: "not_handled" };
  }

  const p = read(WebhookPayload, job.payload, job.type);
  const hub = await deps.store.getWorkspace(hubSlug);
  if (hub && p.actor?.id === hub.routerUserId) return { status: "skipped", outcome: "echo" };

  if (job.type === "Comment") {
    if (!p.data.issueId) return { status: "skipped", outcome: "not_on_issue" };
    const r = await syncCommentOut(
      { hubCommentId: p.data.id, hubIssueId: p.data.issueId, jobId: job.id },
      deps,
    );
    return { status: COMMENT_SKIPS.includes(r.outcome) ? "skipped" : "done", outcome: r.outcome };
  }

  if (job.type === "Project") {
    const r = await onHubProjectChanged({ projectId: p.data.id }, deps);
    return { status: r.outcome === "proposed" ? "done" : "skipped", outcome: r.outcome };
  }

  // An issue can leave one linked project and join another in one change: sync both links.
  const projectIds = [p.data.projectId, p.updatedFrom?.projectId].filter(
    (id, i, all): id is string => typeof id === "string" && id !== "" && all.indexOf(id) === i,
  );
  const outcomes: SyncOutcome[] = [];
  for (const projectId of projectIds) {
    const link = await deps.store.findLiveLinkByHubProject(projectId);
    if (!link) continue;
    outcomes.push(
      (await syncIssueOut({ linkId: link.id, hubIssueId: p.data.id, jobId: job.id }, deps)).outcome,
    );
  }
  if (outcomes.length === 0) return { status: "skipped", outcome: "not_linked" };
  const done = outcomes.find((o) => !SKIPPED_OUTCOMES.includes(o));
  return done
    ? { status: "done", outcome: done }
    : { status: "skipped", outcome: outcomes[0] ?? "unchanged" };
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
