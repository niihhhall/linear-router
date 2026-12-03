/**
 * Follow up jobs (T13, T14). A change made through MCP is written by the router's own app user, so
 * its webhook is skipped by the echo guard; the tool queues a follow up job instead, and the worker
 * syncs that item to the linked workspace.
 */

import { z } from "zod";
import type { StorePort } from "../adapters/store-port.js";

export const FOLLOW_UP_JOB = "RouterFollowUp";

export const FollowUpPayload = z.object({
  kind: z.enum(["issue", "comment", "project"]),
  workspace: z.string().min(1),
  id: z.string().min(1),
});
export type FollowUpPayload = z.infer<typeof FollowUpPayload>;

/** Queues one follow up job. The delivery id is unique per call, so every change is synced. */
export async function queueFollowUp(
  store: StorePort,
  hubSlug: string,
  payload: FollowUpPayload,
  now: Date,
): Promise<string> {
  const r = await store.enqueueJob(
    {
      deliveryId: `mcp:${payload.kind}:${payload.workspace}:${payload.id}:${now.getTime()}`,
      sourceSlug: hubSlug,
      type: FOLLOW_UP_JOB,
      action: "update",
      payload,
    },
    now,
  );
  return r.jobId;
}
