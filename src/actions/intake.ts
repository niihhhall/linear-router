/**
 * Webhook intake (R3, R4): check, store one job, answer. No Linear calls here (tech rule 5).
 *
 * Order: size, workspace, secret, signature, body, freshness, delivery id, store. A failed check is
 * logged and dropped. Logs hold slug, delivery id, type, action and error class only (tech rule 8).
 */

import type { LogPort } from "../adapters/log-port.js";
import type { StorePort } from "../adapters/store-port.js";
import { ConfigError, RouterError } from "../domain/errors.js";
import type { Registry } from "../domain/registry.js";
import { isFresh, parseEnvelope, verifySignature } from "../domain/webhook.js";

/** Linear payloads are small; anything over 1 MiB is refused. */
export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

const DELIVERY_ID = /^[A-Za-z0-9-]{1,100}$/;
const SAFE_SLUG = /^[a-z][a-z0-9-]{0,39}$/;

export interface IntakeRequest {
  workspace: string;
  rawBody: Uint8Array;
  header(name: string): string | null;
  now: Date;
}

export type IntakeOutcome =
  | "queued"
  | "duplicate"
  | "too_large"
  | "unknown_workspace"
  | "no_secret"
  | "bad_signature"
  | "bad_request"
  | "stale"
  | "store_unavailable"
  | "store_failed";

export interface IntakeResult {
  status: 200 | 400 | 401 | 404 | 413 | 500 | 503;
  outcome: IntakeOutcome;
  jobId?: string;
}

export interface IntakeDeps {
  registry: Registry;
  store: StorePort;
  log: LogPort;
}

export async function intake(req: IntakeRequest, deps: IntakeDeps): Promise<IntakeResult> {
  const { registry, store, log } = deps;
  // Only log values that match a known shape; the path and headers come from the internet.
  const workspace = SAFE_SLUG.test(req.workspace) ? req.workspace : "invalid";
  const rawDelivery = (req.header("linear-delivery") ?? "").trim();
  const deliveryId = DELIVERY_ID.test(rawDelivery) ? rawDelivery : null;

  const reject = (result: IntakeResult, errorClass: string | null): IntakeResult => {
    log.warn("intake.rejected", {
      workspace,
      deliveryId,
      outcome: result.outcome,
      status: result.status,
      errorClass,
    });
    return result;
  };

  if (req.rawBody.byteLength > WEBHOOK_MAX_BODY_BYTES) {
    return reject({ status: 413, outcome: "too_large" }, null);
  }

  try {
    registry.get(req.workspace);
  } catch (err) {
    if (err instanceof ConfigError)
      return reject({ status: 404, outcome: "unknown_workspace" }, "ConfigError");
    throw err;
  }

  let secret: string;
  try {
    secret = registry.webhookSecret(req.workspace);
  } catch (err) {
    // Fail closed: never accept an unsigned webhook. 503 makes Linear retry after the secret is set.
    if (err instanceof ConfigError)
      return reject({ status: 503, outcome: "no_secret" }, "ConfigError");
    throw err;
  }

  if (!verifySignature(req.rawBody, req.header("linear-signature"), secret)) {
    return reject({ status: 401, outcome: "bad_signature" }, "SignatureError");
  }

  const envelope = parseEnvelope(new TextDecoder().decode(req.rawBody));
  if (!envelope) return reject({ status: 400, outcome: "bad_request" }, null);

  if (!isFresh(envelope.webhookTimestamp, req.now.getTime())) {
    return reject({ status: 401, outcome: "stale" }, "SignatureError");
  }

  if (!deliveryId) return reject({ status: 400, outcome: "bad_request" }, null);

  try {
    const { jobId, duplicate } = await store.enqueueJob(
      {
        deliveryId,
        sourceSlug: req.workspace,
        type: envelope.type,
        action: envelope.action,
        payload: envelope.body,
      },
      req.now,
    );
    log.info("intake.queued", {
      workspace,
      deliveryId,
      jobId,
      type: envelope.type,
      action: envelope.action,
      duplicate,
    });
    return { status: 200, outcome: duplicate ? "duplicate" : "queued", jobId };
  } catch (err) {
    if (err instanceof ConfigError) {
      // The workspace is not recorded in the store yet (bootstrap failed). Linear retries later.
      return reject({ status: 503, outcome: "store_unavailable" }, "ConfigError");
    }
    const errorClass =
      err instanceof RouterError ? err.code : err instanceof Error ? err.name : "unknown";
    return reject({ status: 500, outcome: "store_failed" }, errorClass);
  }
}
