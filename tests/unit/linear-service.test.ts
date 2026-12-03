import { describe, expect, it } from "vitest";
import { AuthError, ConfigError, LinearError, RateLimitError } from "../../src/domain/errors.js";
import { createRegistry, type WorkspaceConfig } from "../../src/domain/registry.js";
import { createLinearPorts } from "../../src/services/linear.js";

const NOW = 1_800_000_000_000;
const DAY_MS = 86_400_000;
const GRAPHQL_URL = "https://api.linear.app/graphql";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const ACME_SECRET = "acme-client-SECRETVALUE";

const workspaces: WorkspaceConfig[] = [
  {
    slug: "markeye",
    role: "hub",
    clientIdEnv: "ID_M",
    clientSecretEnv: "SECRET_M",
    webhookSecretEnv: "HOOK_M",
    test: false,
  },
  {
    slug: "acme",
    role: "client",
    clientIdEnv: "ID_A",
    clientSecretEnv: "SECRET_A",
    webhookSecretEnv: "HOOK_A",
    test: true,
  },
  {
    slug: "nokey",
    role: "client",
    clientIdEnv: "ID_N",
    clientSecretEnv: "SECRET_N",
    webhookSecretEnv: "HOOK_N",
    test: false,
  },
];
const registry = createRegistry(workspaces, {
  ID_M: "markeye-id",
  SECRET_M: "markeye-client-SECRETVALUE",
  ID_A: "acme-id",
  SECRET_A: ACME_SECRET,
});

const VIEWER = {
  viewer: { id: "user-1", name: "Workspace Router", app: true },
  organization: { id: "org-1", name: "Acme", urlKey: "acme" },
};

type Reply = Response | Error;

interface Harness {
  calls: { url: string; auth: string | null; body: string }[];
  tokenCalls: URLSearchParams[];
  sleeps: number[];
  advance: (ms: number) => void;
  ports: ReturnType<typeof createLinearPorts>;
}

function token(accessToken: string, expiresInSeconds = 30 * 86_400): Response {
  return new Response(
    JSON.stringify({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: expiresInSeconds,
      scope: "read write",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** GraphQL replies come from `replies`; token replies from `tokenReplies`, else a new token each time. */
function harness(replies: Reply[], tokenReplies: Reply[] = []): Harness {
  const calls: Harness["calls"] = [];
  const tokenCalls: URLSearchParams[] = [];
  const sleeps: number[] = [];
  let clock = NOW;
  let issued = 0;
  const fetchFake = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url) === TOKEN_URL) {
      tokenCalls.push(new URLSearchParams(String(init?.body ?? "")));
      const next = tokenReplies.shift();
      if (next instanceof Error) throw next;
      if (next) return next;
      issued += 1;
      return token(`tok-${issued}`);
    }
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
  return {
    calls,
    tokenCalls,
    sleeps,
    advance: (ms) => {
      clock += ms;
    },
    ports,
  };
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

function tokenFail(status: number, description: string): Response {
  return new Response(JSON.stringify({ error: "invalid_client", error_description: description }), {
    status,
    headers: { "content-type": "application/json" },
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

describe("app token", () => {
  it("gets an app token with client credentials and the one scope set", async () => {
    const h = harness([ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.tokenCalls).toHaveLength(1);
    const form = h.tokenCalls[0];
    expect(form?.get("grant_type")).toBe("client_credentials");
    expect(form?.get("scope")).toBe("read,write");
    expect(form?.get("client_id")).toBe("acme-id");
    expect(form?.get("client_secret")).toBe(ACME_SECRET);
    expect(h.calls[0]?.auth).toBe("Bearer tok-1");
    expect(h.calls[0]?.url).toBe(GRAPHQL_URL);
  });

  it("keeps the token and uses it again", async () => {
    const h = harness([ok(VIEWER), ok(VIEWER)]);
    const port = h.ports.forWorkspace("acme");
    await port.viewer();
    await port.viewer();
    expect(h.tokenCalls).toHaveLength(1);
    expect(h.calls.map((c) => c.auth)).toEqual(["Bearer tok-1", "Bearer tok-1"]);
  });

  it("gets a new token when less than one day is left", async () => {
    const h = harness([ok(VIEWER), ok(VIEWER)]);
    const port = h.ports.forWorkspace("acme");
    await port.viewer();
    h.advance(29 * DAY_MS + 1);
    await port.viewer();
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.calls[1]?.auth).toBe("Bearer tok-2");
  });

  it("gets a new token once after a 401 (revoked token), then succeeds", async () => {
    const h = harness([fail(401, null), ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.calls.map((c) => c.auth)).toEqual(["Bearer tok-1", "Bearer tok-2"]);
    expect(h.sleeps).toEqual([]);
  });

  it("gives AuthError when the new token is rejected too", async () => {
    const h = harness([fail(401, null), fail(401, null)]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(AuthError);
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.calls).toHaveLength(2);
  });

  it("shares one token request between parallel calls", async () => {
    const h = harness([ok(VIEWER), ok(VIEWER), ok(VIEWER)]);
    const port = h.ports.forWorkspace("acme");
    await Promise.all([port.viewer(), port.viewer(), port.viewer()]);
    expect(h.tokenCalls).toHaveLength(1);
  });

  it("keeps one token per workspace", async () => {
    const h = harness([ok(VIEWER), ok(VIEWER)]);
    await h.ports.forWorkspace("acme").viewer();
    await h.ports.forWorkspace("markeye").viewer();
    expect(h.tokenCalls.map((f) => f.get("client_id"))).toEqual(["acme-id", "markeye-id"]);
    expect(h.calls.map((c) => c.auth)).toEqual(["Bearer tok-1", "Bearer tok-2"]);
  });

  it("gives AuthError with no GraphQL call when the app id or secret is wrong", async () => {
    const h = harness([], [tokenFail(401, "Client authentication failed")]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toMatch(/app credentials/);
    expect(h.calls).toHaveLength(0);
  });

  it("says to turn on client credentials when the app does not allow them", async () => {
    const h = harness(
      [],
      [tokenFail(400, "Client does not support the client_credentials grant type")],
    );
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toMatch(/Client credentials/);
  });

  it("retries a token request that cannot reach Linear", async () => {
    const h = harness([ok(VIEWER)], [new TypeError("fetch failed")]);
    await h.ports.forWorkspace("acme").viewer();
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.sleeps).toEqual([500]);
  });

  it("gives LinearError on a token reply it cannot read", async () => {
    const bad = new Response(JSON.stringify({ token_type: "Bearer" }), { status: 200 });
    const h = harness([], [bad]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err).toBeInstanceOf(LinearError);
    expect(h.calls).toHaveLength(0);
  });

  it("never puts the secret or a token into an error message", async () => {
    const h = harness([fail(401, null), fail(401, null)]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err.message).not.toContain(ACME_SECRET);
    expect(err.message).not.toContain("tok-");
    const h2 = harness([], [tokenFail(401, "Client authentication failed")]);
    const err2 = await caught(h2.ports.forWorkspace("acme").viewer());
    expect(err2.message).not.toContain(ACME_SECRET);
    expect(err2.message).not.toContain("acme-id");
  });
});

describe("createLinearPorts", () => {
  it("reads the viewer and says whether it is an app", async () => {
    const h = harness([ok(VIEWER)]);
    expect(await h.ports.forWorkspace("acme").viewer()).toEqual({
      userId: "user-1",
      userName: "Workspace Router",
      isApp: true,
      organizationId: "org-1",
      organizationName: "Acme",
      urlKey: "acme",
    });
  });

  it("treats a viewer without the app field as not an app", async () => {
    const h = harness([ok({ ...VIEWER, viewer: { id: "user-2", name: "Nihal" } })]);
    expect((await h.ports.forWorkspace("acme").viewer()).isApp).toBe(false);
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

  it("fails closed before any request on an unknown workspace or missing app credentials (R2)", () => {
    const h = harness([]);
    expect(() => h.ports.forWorkspace("nobody")).toThrow(ConfigError);
    expect(() => h.ports.forWorkspace("nokey")).toThrow(/ID_N/);
    expect(h.calls).toHaveLength(0);
    expect(h.tokenCalls).toHaveLength(0);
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

  it("does not retry a forbidden reply and gives AuthError", async () => {
    for (const reply of [fail(403, null), fail(400, "forbidden")]) {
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

  it("puts slug and step in errors, never Linear's message text", async () => {
    const h = harness([fail(400, "invalid input")]);
    const err = await caught(h.ports.forWorkspace("acme").viewer());
    expect(err.message).toContain('"acme"');
    expect(err.message).toContain("viewer");
    expect(err.message).not.toContain("secret issue text");
    expect(err.cause).toBeUndefined();
  });
});
