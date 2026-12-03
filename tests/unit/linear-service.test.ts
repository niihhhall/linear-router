import { describe, expect, it } from "vitest";
import { AuthError, ConfigError, LinearError, RateLimitError } from "../../src/domain/errors.js";
import { createRegistry, type WorkspaceConfig } from "../../src/domain/registry.js";
import { createLinearPorts } from "../../src/services/linear.js";

const HUB_KEY = "lin_api_HUBKEYSECRET";
const ACME_KEY = "lin_api_ACMEKEYSECRET";
const NOW = 1_800_000_000_000;

const workspaces: WorkspaceConfig[] = [
  {
    slug: "markeye",
    role: "hub",
    apiKeyEnv: "LINEAR_KEY_MARKEYE",
    webhookSecretEnv: "S_M",
    test: false,
  },
  {
    slug: "acme",
    role: "client",
    apiKeyEnv: "LINEAR_KEY_ACME",
    webhookSecretEnv: "S_A",
    test: true,
  },
  {
    slug: "nokey",
    role: "client",
    apiKeyEnv: "LINEAR_KEY_NOKEY",
    webhookSecretEnv: "S_N",
    test: false,
  },
];
const registry = createRegistry(workspaces, {
  LINEAR_KEY_MARKEYE: HUB_KEY,
  LINEAR_KEY_ACME: ACME_KEY,
});

const VIEWER = {
  viewer: { id: "user-1", name: "Router Bot" },
  organization: { id: "org-1", name: "Acme", urlKey: "acme" },
};

type Reply = Response | Error;

interface Harness {
  calls: { url: string; auth: string | null; body: string }[];
  sleeps: number[];
  ports: ReturnType<typeof createLinearPorts>;
}

function harness(replies: Reply[]): Harness {
  const calls: Harness["calls"] = [];
  const sleeps: number[] = [];
  let clock = NOW;
  const fetchFake = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(url), auth: h.get("authorization"), body: String(init?.body ?? "") });
    const next = replies.shift();
    if (!next) throw new Error("test: no reply left");
    if (next instanceof Error) throw next;
    return next;
  };
  const ports = createLinearPorts(registry, {
    fetch: fetchFake as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    random: () => 0,
  });
  return { calls, sleeps, ports };
}

function ok(data: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

function fail(
  status: number,
  type: string | null,
  extraHeaders: Record<string, string> = {},
): Response {
  const errors = type
    ? [{ message: `secret issue text ${type}`, extensions: { type, code: type.toUpperCase() } }]
    : undefined;
  return new Response(JSON.stringify(errors ? { errors } : {}), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error("test: expected a rejection");
}

describe("createLinearPorts", () => {
  it("reads the viewer with the key of the asked workspace only", async () => {
    const h = harness([
      ok(VIEWER),
      ok({ ...VIEWER, organization: { id: "org-0", name: "Markeye", urlKey: "markeye" } }),
    ]);
    expect(await h.ports.forWorkspace("acme").viewer()).toEqual({
      userId: "user-1",
      userName: "Router Bot",
      organizationId: "org-1",
      organizationName: "Acme",
      urlKey: "acme",
    });
    await h.ports.forWorkspace("markeye").viewer();
    expect(h.calls.map((c) => c.auth)).toEqual([ACME_KEY, HUB_KEY]);
    expect(h.calls[0]?.url).toBe("https://api.linear.app/graphql");
  });

  it("asks viewer and organization in one request", async () => {
    const h = harness([ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.body).toContain("viewer");
    expect(h.calls[0]?.body).toContain("organization");
  });

  it("gives the same port for the same workspace", () => {
    const h = harness([]);
    expect(h.ports.forWorkspace("acme")).toBe(h.ports.forWorkspace("acme"));
  });

  it("fails closed before any request on an unknown workspace or a missing key (R2)", () => {
    const h = harness([]);
    expect(() => h.ports.forWorkspace("nobody")).toThrow(ConfigError);
    expect(() => h.ports.forWorkspace("nokey")).toThrow(/LINEAR_KEY_NOKEY/);
    expect(h.calls).toHaveLength(0);
  });

  it("waits for Retry-After on a rate limit, then succeeds (tech rule 9)", async () => {
    const h = harness([fail(429, "ratelimited", { "Retry-After": "2" }), ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.sleeps).toEqual([2000]);
    expect(h.calls).toHaveLength(2);
  });

  it("gives RateLimitError after 3 tries", async () => {
    const h = harness([
      fail(429, "ratelimited", { "Retry-After": "1" }),
      fail(429, "ratelimited", { "Retry-After": "1" }),
      fail(429, "ratelimited", { "Retry-After": "1" }),
    ]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(RateLimitError);
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([1000, 1000]);
  });

  it("gives RateLimitError at once when the wait is longer than the cap", async () => {
    const h = harness([fail(429, "ratelimited", { "Retry-After": "3600" })]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(RateLimitError);
    expect(h.sleeps).toEqual([]);
  });

  it("does not retry an auth failure and gives AuthError", async () => {
    for (const reply of [fail(401, null), fail(403, null), fail(400, "authentication error")]) {
      const h = harness([reply]);
      const err = await caught(h.ports.forWorkspace("acme").viewer());
      expect(err).toBeInstanceOf(AuthError);
      expect(h.calls).toHaveLength(1);
    }
  });

  it("retries a server error and a network error", async () => {
    const h = harness([fail(500, null), new TypeError("fetch failed"), ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([500, 1000]);
  });

  it("gives LinearError when server errors do not stop", async () => {
    const h = harness([fail(502, null), fail(502, null), fail(502, null)]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(LinearError);
    expect(h.calls).toHaveLength(3);
  });

  it("does not retry a bad request", async () => {
    const h = harness([fail(400, "invalid input")]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(LinearError);
    expect(h.calls).toHaveLength(1);
  });

  it("waits before the next request when no requests remain", async () => {
    const h = harness([
      ok(VIEWER, {
        "X-RateLimit-Requests-Remaining": "0",
        "X-RateLimit-Requests-Reset": String(NOW + 5000),
      }),
      ok(VIEWER),
    ]);
    const port = h.ports.forWorkspace("acme");
    await port.viewer();
    expect(h.sleeps).toEqual([]);
    await port.viewer();
    expect(h.sleeps).toEqual([5000]);
  });

  it("keeps rate limit state per workspace", async () => {
    const h = harness([
      ok(VIEWER, {
        "X-RateLimit-Requests-Remaining": "0",
        "X-RateLimit-Requests-Reset": String(NOW + 5000),
      }),
      ok(VIEWER),
    ]);
    await h.ports.forWorkspace("acme").viewer();
    await h.ports.forWorkspace("markeye").viewer();
    expect(h.sleeps).toEqual([]);
  });

  it("puts slug and step in errors, never the key or Linear's message text", async () => {
    const h = harness([fail(400, "invalid input")]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err.message).toContain('"acme"');
    expect(err.message).toContain("viewer");
    expect(err.message).not.toContain(ACME_KEY);
    expect(err.message).not.toContain("secret issue text");
    expect(err.cause).toBeUndefined();
  });
});
