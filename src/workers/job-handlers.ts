/**
 * The one place new job types plug into the worker: handler specs keyed by job type and source side.
 *
 * A router job (one the router queued itself, for example `RouterCopyIssue`) is looked up by type
 * only. A Linear webhook is looked up by its type and the side it came from. The list of built in
 * handlers is `handlers/index.ts`; a new job type is one module plus one line there.
 */

import { z } from "zod";
import type { LinkDeps } from "../actions/link.js";
import type { SyncDeps } from "../actions/sync-issue.js";
import type { AlertPort } from "../adapters/alert-port.js";
import type { Job, Side } from "../adapters/store-port.js";
import { ConfigError, GuardrailError } from "../domain/errors.js";

export interface Handled {
  status: "done" | "skipped";
  outcome: string;
}

/** The fields every Linear webhook payload has. */
export const WebhookJobPayload = z.object({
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
export type WebhookJobPayload = z.infer<typeof WebhookJobPayload>;

/** Reads a job payload; a payload that does not fit is a GuardrailError. */
export function readJobPayload<T>(schema: z.ZodType<T>, payload: unknown, type: string): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success)
    throw new GuardrailError(`a ${type} job has a payload the worker cannot read`);
  return parsed.data;
}

export type WorkerDeps = SyncDeps &
  LinkDeps & {
    /** Handler lookup; default is the built in list in handlers/index.ts. Tests inject their own. */
    handlers?: JobHandlers;
    /** Alerts for jobs that failed for good (T17). None: no alert. */
    alerts?: AlertPort;
  };

export interface WebhookHandlerInput {
  job: Job;
  payload: WebhookJobPayload;
  side: Side;
  deps: WorkerDeps;
}

/** A Linear webhook type from one side. The worker reads the payload and runs the actor echo guard first. */
export interface WebhookHandlerSpec {
  kind: "webhook";
  /** Linear webhook type, for example `Issue`, `Comment`, `Project`, `Document`, `Cycle`. */
  type: string;
  /** The side the webhook came from. */
  side: Side;
  handle(input: WebhookHandlerInput): Promise<Handled>;
}

/** A job the router queued itself, for example `RouterCopyIssue`. Looked up by type only. */
export interface RouterJobSpec {
  kind: "router";
  type: string;
  handle(input: { job: Job; deps: WorkerDeps }): Promise<Handled>;
}

export type JobHandlerSpec = WebhookHandlerSpec | RouterJobSpec;

export interface JobHandlers {
  routerJob(type: string): RouterJobSpec | undefined;
  webhook(type: string, side: Side): WebhookHandlerSpec | undefined;
}

/** Builds the lookup. A repeated (type, side), a repeated router type, or a router type that is also a webhook type: ConfigError. */
export function createJobHandlers(specs: readonly JobHandlerSpec[]): JobHandlers {
  const routers = new Map<string, RouterJobSpec>();
  const webhooks = new Map<string, WebhookHandlerSpec>();
  const webhookTypes = new Set<string>();
  for (const spec of specs) {
    if (spec.kind === "router") {
      if (routers.has(spec.type)) throw new ConfigError(`two handlers for router job ${spec.type}`);
      routers.set(spec.type, spec);
    } else {
      const key = `${spec.side}:${spec.type}`;
      if (webhooks.has(key))
        throw new ConfigError(`two handlers for ${spec.side} webhook ${spec.type}`);
      webhooks.set(key, spec);
      webhookTypes.add(spec.type);
    }
  }
  for (const type of routers.keys()) {
    if (webhookTypes.has(type))
      throw new ConfigError(`job type ${type} is both a router job and a webhook type`);
  }
  return {
    routerJob: (type) => routers.get(type),
    webhook: (type, side) => webhooks.get(`${side}:${type}`),
  };
}
