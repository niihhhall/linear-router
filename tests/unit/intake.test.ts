import { beforeEach, describe, expect, it } from "vitest";
import { type IntakeRequest, intake, WEBHOOK_MAX_BODY_BYTES } from "../../src/actions/intake.js";
import type { StorePort } from "../../src/adapters/store-port.js";
import { signBody } from "../../src/domain/webhook.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { HOOK_SECRETS, recordingLog, testRegistry } from "../support/fakes.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const DELIVERY = "234d1a4e-b617-4388-90fe-adc3633d6b72";
const SECRET_TEXT = "Customer said: please fix the invoice";

function body(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: "update",
    type: "Issue",
    webhookTimestamp: NOW.getTime() - 2000,
    organizationId: "org-acme",
    actor: { id: "user-1", type: "user" },
    data: { id: "issue-1", title: SECRET_TEXT },
    ...overrides,
  });
}

function request(
  text: string,
  opts: { workspace?: string; secret?: string; headers?: Record<string, string> } = {},
): IntakeRequest {
  const headers: Record<string, string> = {
    "linear-delivery": DELIVERY,
    "linear-event": "Issue",
    "linear-signature": signBody(text, opts.secret ?? HOOK_SECRETS.acme),
    ...(opts.headers ?? {}),
  };
  return {
    workspace: opts.workspace ?? "acme",
    rawBody: new TextEncoder().encode(text),
    header: (name) => headers[name.toLowerCase()] ?? null,
    now: NOW,
  };
}

describe("intake (R3, R4, tech rule 5)", () => {
  let store: StorePort;
  let log: ReturnType<typeof recordingLog>;
  const registry = testRegistry();

  beforeEach(async () => {
    store = createMemoryStore();
    log = recordingLog();
    for (const slug of ["markeye", "acme", "nosecret"]) {
      await store.upsertWorkspace({
        slug,
        role: slug === "markeye" ? "hub" : "client",
        linearOrgId: `org-${slug}`,
        routerUserId: `app-${slug}`,
        test: slug === "acme",
      });
    }
  });

  const deps = () => ({ registry, store, log });

  it("stores a signed, fresh webhook as one queued job and answers 200", async () => {
    const result = await intake(request(body()), deps());
    expect(result.status).toBe(200);
    expect(result.outcome).toBe("queued");
    const job = await store.getJob(result.jobId ?? "");
    expect(job).toMatchObject({
      deliveryId: DELIVERY,
      sourceSlug: "acme",
      type: "Issue",
      action: "update",
      status: "queued",
    });
    expect(job).not.toBeNull();
    expect((job as { payload: { data: { id: string } } }).payload.data.id).toBe("issue-1");
  });

  it("answers 200 and stores nothing new for a repeated delivery (R4)", async () => {
    const first = await intake(request(body()), deps());
    const again = await intake(request(body()), deps());
    expect(again).toMatchObject({ status: 200, outcome: "duplicate", jobId: first.jobId });
    expect(await store.claimJob(new Date(NOW.getTime() + 1000))).not.toBeNull();
    expect(await store.claimJob(new Date(NOW.getTime() + 1000))).toBeNull();
  });

  it("drops a bad signature with 401 and logs SignatureError (R3)", async () => {
    const result = await intake(request(body(), { secret: "wrong" }), deps());
    expect(result).toMatchObject({ status: 401, outcome: "bad_signature" });
    expect(log.lines.find((l) => l.event === "intake.rejected")?.fields.errorClass).toBe(
      "SignatureError",
    );
    expect(await store.claimJob(new Date(NOW.getTime() + 1000))).toBeNull();
  });

  it("never accepts the signature of another workspace", async () => {
    const result = await intake(request(body(), { secret: HOOK_SECRETS.markeye }), deps());
    expect(result.status).toBe(401);
  });

  it("drops a webhook older than 60 seconds with 401 (replay guard)", async () => {
    const result = await intake(
      request(body({ webhookTimestamp: NOW.getTime() - 61_000 })),
      deps(),
    );
    expect(result).toMatchObject({ status: 401, outcome: "stale" });
  });

  it("answers 404 for an unknown workspace", async () => {
    const result = await intake(request(body(), { workspace: "nobody" }), deps());
    expect(result).toMatchObject({ status: 404, outcome: "unknown_workspace" });
  });

  it("answers 503 when the workspace has no webhook secret, so Linear retries (fail closed)", async () => {
    const result = await intake(
      request(body(), { workspace: "nosecret", secret: "anything" }),
      deps(),
    );
    expect(result).toMatchObject({ status: 503, outcome: "no_secret" });
    expect(log.lines.some((l) => l.fields.errorClass === "ConfigError")).toBe(true);
  });

  it("answers 413 for a body over the size limit, before any other work", async () => {
    const big = "x".repeat(WEBHOOK_MAX_BODY_BYTES + 1);
    const result = await intake(request(big), deps());
    expect(result).toMatchObject({ status: 413, outcome: "too_large" });
  });

  it("answers 400 for a signed body that is not a webhook", async () => {
    expect((await intake(request("{not json"), deps())).outcome).toBe("bad_request");
    expect((await intake(request(JSON.stringify({ hello: 1 })), deps())).status).toBe(400);
  });

  it("answers 400 when the delivery id is missing or too long", async () => {
    expect(
      (await intake(request(body(), { headers: { "linear-delivery": "" } }), deps())).status,
    ).toBe(400);
    expect(
      (await intake(request(body(), { headers: { "linear-delivery": "d".repeat(200) } }), deps()))
        .status,
    ).toBe(400);
  });

  it("answers 503 when the workspace is not recorded in the store yet", async () => {
    const empty = createMemoryStore();
    const result = await intake(request(body()), { registry, store: empty, log });
    expect(result).toMatchObject({ status: 503, outcome: "store_unavailable" });
  });

  it("answers 500 when the store fails, so Linear retries", async () => {
    const broken: StorePort = {
      ...store,
      enqueueJob: async () => {
        throw new Error("connection reset");
      },
    };
    const result = await intake(request(body()), { registry, store: broken, log });
    expect(result).toMatchObject({ status: 500, outcome: "store_failed" });
  });

  it("logs ids and codes only, never issue text, secrets or signatures (tech rule 8)", async () => {
    await intake(request(body()), deps());
    await intake(request(body(), { secret: "wrong" }), deps());
    const text = JSON.stringify(log.lines);
    expect(text).toContain(DELIVERY);
    expect(text).not.toContain(SECRET_TEXT);
    expect(text).not.toContain(HOOK_SECRETS.acme);
    expect(text).not.toContain(signBody(body(), HOOK_SECRETS.acme));
  });
});
