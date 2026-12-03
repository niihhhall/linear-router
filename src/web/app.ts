/**
 * HTTP routes of `router-web`: the Linear webhook door and the health check.
 *
 * The webhook route only checks, stores a job and answers (tech rule 5). The health check names no
 * secrets.
 */

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { intake, WEBHOOK_MAX_BODY_BYTES } from "../actions/intake.js";
import type { LogPort } from "../adapters/log-port.js";
import type { StorePort } from "../adapters/store-port.js";
import type { Registry } from "../domain/registry.js";

export interface AppDeps {
  registry: Registry;
  store: StorePort;
  log: LogPort;
  now?: () => Date;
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

  return app;
}
