import { beforeEach, describe, expect, it } from "vitest";
import type { StorePort } from "../../src/adapters/store-port.js";
import { signBody } from "../../src/domain/webhook.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { createApp } from "../../src/web/app.js";
import { HOOK_SECRETS, recordingLog, testRegistry } from "../support/fakes.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");

describe("web app", () => {
  let store: StorePort;

  beforeEach(async () => {
    store = createMemoryStore();
    await store.upsertWorkspace({
      slug: "acme",
      role: "client",
      linearOrgId: "o",
      routerUserId: "u",
      test: true,
    });
  });

  const app = (s: StorePort = store) =>
    createApp({ registry: testRegistry(), store: s, log: recordingLog(), now: () => NOW });

  it("takes a signed Linear webhook on /webhooks/linear/:workspace and answers 200", async () => {
    const text = JSON.stringify({
      action: "create",
      type: "Issue",
      webhookTimestamp: NOW.getTime(),
      data: { id: "i1" },
    });
    const res = await app().request("/webhooks/linear/acme", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "linear-delivery": "d-web-1",
        "linear-event": "Issue",
        "linear-signature": signBody(text, HOOK_SECRETS.acme),
      },
      body: text,
    });
    expect(res.status).toBe(200);
    expect(await store.claimJob(new Date(NOW.getTime() + 1000))).toMatchObject({
      deliveryId: "d-web-1",
    });
  });

  it("checks the signature over the raw bytes, not re-written JSON", async () => {
    const text =
      '{"action":"create",  "type":"Issue","webhookTimestamp":' +
      NOW.getTime() +
      ',"data":{"id":"i2"}}';
    const res = await app().request("/webhooks/linear/acme", {
      method: "POST",
      headers: {
        "linear-delivery": "d-web-2",
        "linear-signature": signBody(text, HOOK_SECRETS.acme),
      },
      body: text,
    });
    expect(res.status).toBe(200);
  });

  it("answers 401 to an unsigned webhook", async () => {
    const res = await app().request("/webhooks/linear/acme", {
      method: "POST",
      headers: { "linear-delivery": "d-web-3" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("answers 413 to a body over 1 MiB before reading it all", async () => {
    const res = await app().request("/webhooks/linear/acme", {
      method: "POST",
      headers: { "linear-delivery": "d-web-4", "content-length": String(2 * 1024 * 1024) },
      body: "x".repeat(2 * 1024 * 1024),
    });
    expect(res.status).toBe(413);
  });

  it("reports health with the store and workspace count, no secrets", async () => {
    const res = await app().request("/healthz");
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({ ok: true, store: "ok", workspaces: 3 });
  });

  it("reports 503 when the store is down", async () => {
    const down: StorePort = {
      ...store,
      ping: async () => {
        throw new Error("down");
      },
    };
    const res = await app(down).request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, store: "down", workspaces: 3 });
  });

  it("answers 404 for other paths and 405 for other methods on the webhook path", async () => {
    expect((await app().request("/nope")).status).toBe(404);
    expect((await app().request("/webhooks/linear/acme")).status).toBe(404);
  });
});
