/**
 * HTTP routes of `router-web`: the Linear webhook door and the health check.
 *
 * The webhook route only checks, stores a job and answers (tech rule 5). The health check names no
 * secrets.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { intake, WEBHOOK_MAX_BODY_BYTES } from "../actions/intake.js";
import type { LogPort } from "../adapters/log-port.js";
import type { StorePort } from "../adapters/store-port.js";
import type { Registry } from "../domain/registry.js";
import { createMcpServer } from "../mcp/server.js";
import type { McpDeps } from "../mcp/tools.js";

export interface AppDeps {
  registry: Registry;
  store: StorePort;
  log: LogPort;
  now?: () => Date;
  /** Hosted MCP (T15). Missing, or a token shorter than 32 characters: `/mcp` answers 503. */
  mcp?: { token: string | null; deps: McpDeps };
}

/** Shortest bearer token the hosted MCP accepts. */
export const MCP_MIN_TOKEN_LENGTH = 32;
const MCP_MAX_BODY_BYTES = 1024 * 1024;

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Constant time check of `Authorization: Bearer <token>`. */
export function bearerMatches(header: string | undefined, token: string): boolean {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  if (!match?.[1]) return false;
  return timingSafeEqual(digest(match[1]), digest(token));
}

export function createApp(deps: AppDeps): Hono {
  const { registry, store, log } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono();

  app.get("/healthz", async (c) => {
    let storeState: "ok" | "down" = "ok";
    try {
      await store.ping();
    } catch {
      storeState = "down";
    }
    const body = { ok: storeState === "ok", store: storeState, workspaces: registry.list().length };
    return c.json(body, storeState === "ok" ? 200 : 503);
  });

  app.post(
    "/webhooks/linear/:workspace",
    bodyLimit({ maxSize: WEBHOOK_MAX_BODY_BYTES, onError: (c) => c.body(null, 413) }),
    async (c) => {
      const rawBody = new Uint8Array(await c.req.arrayBuffer());
      const result = await intake(
        {
          workspace: c.req.param("workspace"),
          rawBody,
          header: (name) => c.req.header(name) ?? null,
          now: now(),
        },
        { registry, store, log },
      );
      return c.body(null, result.status);
    },
  );

  app.all(
    "/mcp",
    bodyLimit({ maxSize: MCP_MAX_BODY_BYTES, onError: (c) => c.body(null, 413) }),
    async (c) => {
      const mcp = deps.mcp;
      if (!mcp?.token || mcp.token.length < MCP_MIN_TOKEN_LENGTH) {
        return c.json({ error: "the hosted MCP is not set up (MCP_BEARER_TOKEN)" }, 503);
      }
      if (!bearerMatches(c.req.header("authorization"), mcp.token)) {
        log.warn("mcp.rejected", { reason: "bad_token" });
        return c.json({ error: "unauthorized" }, 401);
      }
      // Stateless: one server and transport per request, JSON replies, no sessions.
      const server = createMcpServer(mcp.deps);
      // No sessionIdGenerator: stateless mode.
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await server.connect(transport);
      try {
        return await transport.handleRequest(c.req.raw);
      } finally {
        await server.close();
      }
    },
  );

  return app;
}
