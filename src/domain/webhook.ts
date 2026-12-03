/**
 * Linear webhook checks (R3). Pure: no network, no clock.
 *
 * Linear signs the raw body with HMAC SHA-256 and the webhook's signing secret, hex encoded in the
 * `Linear-Signature` header. The signed body holds `webhookTimestamp` in ms; a webhook older or newer
 * than 60 seconds is treated as a replay (Linear docs, Securing webhooks).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const WEBHOOK_MAX_AGE_MS = 60_000;

const HEX_SHA256 = /^[0-9a-f]{64}$/i;

/** The hex signature Linear would send for this body. */
export function signBody(rawBody: string | Uint8Array, secret: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/** Constant time check of the `Linear-Signature` header against the raw body. */
export function verifySignature(
  rawBody: string | Uint8Array,
  header: string | null | undefined,
  secret: string,
): boolean {
  if (typeof header !== "string" || !HEX_SHA256.test(header)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(expected, given);
}

/** True when the signed timestamp is within 60 seconds of now, either way. */
export function isFresh(webhookTimestampMs: number, nowMs: number): boolean {
  return (
    Number.isFinite(webhookTimestampMs) &&
    Math.abs(nowMs - webhookTimestampMs) <= WEBHOOK_MAX_AGE_MS
  );
}

const Envelope = z.object({
  action: z.string().min(1).max(64),
  type: z.string().min(1).max(64),
  webhookTimestamp: z.number(),
  organizationId: z.string().optional(),
  actor: z.object({ id: z.string() }).passthrough().nullish(),
});

export interface WebhookEnvelope {
  action: string;
  type: string;
  webhookTimestamp: number;
  organizationId?: string;
  /** Who made the change. The echo guard compares it with the router's app user (R13). */
  actorId: string | null;
  /** The whole parsed body, kept for the worker. */
  body: Record<string, unknown>;
}

/** Parses a signed body. Returns null when it is not JSON or misses a needed field. */
export function parseEnvelope(text: string): WebhookEnvelope | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const parsed = Envelope.safeParse(json);
  if (!parsed.success) return null;
  const { action, type, webhookTimestamp, organizationId, actor } = parsed.data;
  const envelope: WebhookEnvelope = {
    action,
    type,
    webhookTimestamp,
    actorId: actor?.id ?? null,
    body: json as Record<string, unknown>,
  };
  if (organizationId !== undefined) envelope.organizationId = organizationId;
  return envelope;
}
