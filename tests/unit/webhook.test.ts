import { describe, expect, it } from "vitest";
import {
  isFresh,
  parseEnvelope,
  signBody,
  verifySignature,
  WEBHOOK_MAX_AGE_MS,
} from "../../src/domain/webhook.js";

const SECRET = "lin_wh_test_secret";
const BODY = JSON.stringify({
  action: "update",
  type: "Issue",
  webhookTimestamp: 1,
  data: { id: "i1" },
});

describe("verifySignature (R3)", () => {
  it("accepts the HMAC SHA-256 hex of the raw body", () => {
    expect(verifySignature(BODY, signBody(BODY, SECRET), SECRET)).toBe(true);
    expect(verifySignature(Buffer.from(BODY), signBody(BODY, SECRET), SECRET)).toBe(true);
  });

  it("matches the Linear docs example algorithm", async () => {
    const { createHmac } = await import("node:crypto");
    const expected = createHmac("sha256", SECRET).update(BODY).digest("hex");
    expect(signBody(BODY, SECRET)).toBe(expected);
  });

  it("rejects a changed body, a wrong secret or a missing header", () => {
    const sig = signBody(BODY, SECRET);
    expect(verifySignature(`${BODY} `, sig, SECRET)).toBe(false);
    expect(verifySignature(BODY, sig, "other-secret")).toBe(false);
    expect(verifySignature(BODY, null, SECRET)).toBe(false);
    expect(verifySignature(BODY, undefined, SECRET)).toBe(false);
  });

  it("rejects a header that is not 64 hex characters, without throwing", () => {
    const sig = signBody(BODY, SECRET);
    expect(verifySignature(BODY, sig.slice(0, 63), SECRET)).toBe(false);
    expect(verifySignature(BODY, `${sig}00`, SECRET)).toBe(false);
    expect(verifySignature(BODY, "z".repeat(64), SECRET)).toBe(false);
    expect(verifySignature(BODY, "", SECRET)).toBe(false);
  });

  it("accepts upper case hex", () => {
    expect(verifySignature(BODY, signBody(BODY, SECRET).toUpperCase(), SECRET)).toBe(true);
  });
});

describe("isFresh (R3)", () => {
  const now = 1_800_000_000_000;

  it("accepts a timestamp within 60 seconds either way", () => {
    expect(WEBHOOK_MAX_AGE_MS).toBe(60_000);
    expect(isFresh(now, now)).toBe(true);
    expect(isFresh(now - 60_000, now)).toBe(true);
    expect(isFresh(now + 60_000, now)).toBe(true);
  });

  it("rejects an older or a future timestamp", () => {
    expect(isFresh(now - 60_001, now)).toBe(false);
    expect(isFresh(now + 60_001, now)).toBe(false);
    expect(isFresh(Number.NaN, now)).toBe(false);
  });
});

describe("parseEnvelope", () => {
  it("reads action, type, timestamp, organization and actor", () => {
    const text = JSON.stringify({
      action: "create",
      type: "Comment",
      webhookTimestamp: 123,
      organizationId: "org-1",
      actor: { id: "user-1", type: "user", name: "Nihal" },
      data: { id: "c1", body: "text" },
    });
    expect(parseEnvelope(text)).toEqual({
      action: "create",
      type: "Comment",
      webhookTimestamp: 123,
      organizationId: "org-1",
      actorId: "user-1",
      body: JSON.parse(text),
    });
  });

  it("allows a missing or null actor", () => {
    const text = JSON.stringify({
      action: "remove",
      type: "Issue",
      webhookTimestamp: 5,
      actor: null,
      data: {},
    });
    expect(parseEnvelope(text)?.actorId).toBeNull();
  });

  it("returns null for bad JSON or a missing field", () => {
    expect(parseEnvelope("{not json")).toBeNull();
    expect(parseEnvelope(JSON.stringify({ type: "Issue", webhookTimestamp: 1 }))).toBeNull();
    expect(
      parseEnvelope(JSON.stringify({ action: "update", type: "Issue", webhookTimestamp: "1" })),
    ).toBeNull();
    expect(parseEnvelope(JSON.stringify([1, 2]))).toBeNull();
  });
});
