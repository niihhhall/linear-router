import { describe, expect, it } from "vitest";
import { COPY_ISSUE_JOB } from "../../src/actions/link.js";
import { ConfigError } from "../../src/domain/errors.js";
import { JOB_HANDLERS } from "../../src/workers/handlers/index.js";
import {
  createJobHandlers,
  type RouterJobSpec,
  type WebhookHandlerSpec,
} from "../../src/workers/job-handlers.js";

const done = async () => ({ status: "done" as const, outcome: "ok" });
const webhook = (type: string, side: "hub" | "client"): WebhookHandlerSpec => ({
  kind: "webhook",
  type,
  side,
  handle: done,
});
const router = (type: string): RouterJobSpec => ({ kind: "router", type, handle: done });

describe("createJobHandlers", () => {
  it("rejects two handlers for the same webhook type and side", () => {
    expect(() =>
      createJobHandlers([webhook("Issue", "client"), webhook("Issue", "client")]),
    ).toThrow(ConfigError);
  });

  it("rejects two handlers for the same router job", () => {
    expect(() => createJobHandlers([router("X"), router("X")])).toThrow(ConfigError);
  });

  it("rejects a router job type that is also a webhook type", () => {
    expect(() => createJobHandlers([router("Issue"), webhook("Issue", "hub")])).toThrow(
      ConfigError,
    );
  });

  it("allows one type on both sides and finds each", () => {
    const hub = webhook("Issue", "hub");
    const client = webhook("Issue", "client");
    const handlers = createJobHandlers([hub, client, router("X")]);
    expect(handlers.webhook("Issue", "hub")).toBe(hub);
    expect(handlers.webhook("Issue", "client")).toBe(client);
    expect(handlers.webhook("Document", "client")).toBeUndefined();
    expect(handlers.routerJob("X")?.type).toBe("X");
    expect(handlers.routerJob("Issue")).toBeUndefined();
  });

  it("builds the built in list: Phase 1 out handlers plus the Phase 2 handlers", () => {
    const handlers = createJobHandlers(JOB_HANDLERS);
    expect(handlers.webhook("Issue", "client")).toBeDefined();
    expect(handlers.routerJob(COPY_ISSUE_JOB)).toBeDefined();
    for (const type of ["Issue", "Comment", "Project"]) {
      expect(handlers.webhook(type, "hub")).toBeDefined();
    }
    for (const type of ["Issue", "Comment", "Project", "Document"]) {
      expect(handlers.webhook(type, "client")).toBeDefined();
    }
    expect(handlers.webhook("Document", "hub")).toBeDefined();
    expect(handlers.webhook("Cycle", "hub")).toBeUndefined();
    // Project updates go hub to client only.
    expect(handlers.webhook("ProjectUpdate", "hub")).toBeDefined();
    expect(handlers.webhook("ProjectUpdate", "client")).toBeUndefined();
  });
});
