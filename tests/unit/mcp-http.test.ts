import { describe, expect, it } from "vitest";
import type { Guardrails } from "../../src/domain/guardrails.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { bearerMatches, createApp } from "../../src/web/app.js";
import { fakeLinear } from "../support/fake-linear.js";
import { recordingLog, testRegistry } from "../support/fakes.js";

const GUARDRAILS: Guardrails = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
};
const TOKEN = "t".repeat(40);

function app(token: string | null) {
  const registry = testRegistry();
  const store = createMemoryStore();
  const log = recordingLog();
  const ports = fakeLinear({
    markeye: {
      projects: [{ id: "p1", name: "Hub one", labelNames: [], teams: [] }],
      issues: {},
      teams: [],
    },
    acme: { projects: [], issues: {}, teams: [] },
  });
  return createApp({
    registry,
    store,
    log,
    mcp: { token, deps: { registry, ports, store, guardrails: GUARDRAILS, log } },
  });
}

const rpc = (method: string, params: unknown, auth?: string) =>
  new Request("http://router/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(auth ? { authorization: auth } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

describe("hosted MCP route (T15)", () => {
  it("fails closed when no token is set or the token is too short", async () => {
    expect((await app(null).fetch(rpc("initialize", INIT, `Bearer ${TOKEN}`))).status).toBe(503);
    expect((await app("short").fetch(rpc("initialize", INIT, "Bearer short"))).status).toBe(503);
  });

  it("rejects a missing or wrong bearer token", async () => {
    const a = app(TOKEN);
    expect((await a.fetch(rpc("initialize", INIT))).status).toBe(401);
    expect((await a.fetch(rpc("initialize", INIT, `Bearer ${"x".repeat(40)}`))).status).toBe(401);
  });

  it("answers initialize, lists the tools and runs one with the right token", async () => {
    const a = app(TOKEN);
    const init = await a.fetch(rpc("initialize", INIT, `Bearer ${TOKEN}`));
    expect(init.status).toBe(200);
    expect(
      ((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name,
    ).toBe("linear-workspace-router");
    const list = await a.fetch(rpc("tools/list", {}, `Bearer ${TOKEN}`));
    const names = (
      (await list.json()) as { result: { tools: { name: string }[] } }
    ).result.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["list_workspaces", "list_projects", "link_client_project", "resync"]),
    );
    const call = await a.fetch(
      rpc(
        "tools/call",
        { name: "list_projects", arguments: { workspace: "markeye" } },
        `Bearer ${TOKEN}`,
      ),
    );
    const body = (await call.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(body.result.content[0]?.text ?? "[]")).toHaveLength(1);
  });

  it("compares bearer tokens exactly", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
  });
});
