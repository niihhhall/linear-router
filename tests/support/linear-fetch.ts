/** Fake fetch for the Linear service: app token requests are answered, GraphQL replies come from a queue. */

import { createRegistry, type Registry, type WorkspaceConfig } from "../../src/domain/registry.js";
import { createLinearPorts } from "../../src/services/linear.js";

export const TOKEN_URL = "https://api.linear.app/oauth/token";
export const NOW = 1_800_000_000_000;

const WORKSPACES: WorkspaceConfig[] = [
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
];

export function fetchRegistry(env: Record<string, string> = {}): Registry {
  return createRegistry(WORKSPACES, {
    ID_M: "id-m",
    SECRET_M: "secret-m",
    ID_A: "id-a",
    SECRET_A: "secret-a",
    ...env,
  });
}

export interface GraphqlCall {
  query: string;
  variables: Record<string, unknown>;
}

export function linearHarness(replies: (Response | Error)[], registry: Registry = fetchRegistry()) {
  const calls: GraphqlCall[] = [];
  const sleeps: number[] = [];
  let clock = NOW;
  const fetchFake = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url) === TOKEN_URL) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 2_592_000 }), {
        status: 200,
      });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    calls.push({ query: body.query, variables: body.variables ?? {} });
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

export function data(value: unknown): Response {
  return new Response(JSON.stringify({ data: value }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

export function status(code: number): Response {
  return new Response(JSON.stringify({}), {
    status: code,
    headers: { "content-type": "application/json" },
  });
}

export async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error("test: expected a rejection");
}
