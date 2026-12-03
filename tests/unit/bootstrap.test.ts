import { describe, expect, it } from "vitest";
import { recordWorkspaces } from "../../src/actions/bootstrap.js";
import { AuthError } from "../../src/domain/errors.js";
import { createMemoryStore } from "../../src/services/memory-store.js";
import { fakePorts, recordingLog, testRegistry } from "../support/fakes.js";

const viewer = (slug: string, isApp = true) => ({
  userId: `app-${slug}`,
  userName: "Workspace Router",
  isApp,
  organizationId: `org-${slug}`,
  organizationName: slug,
  urlKey: slug,
});

describe("recordWorkspaces", () => {
  it("records each workspace with its org and the router's app user", async () => {
    const store = createMemoryStore();
    const log = recordingLog();
    const results = await recordWorkspaces({
      registry: testRegistry(),
      ports: fakePorts({
        markeye: viewer("markeye"),
        acme: viewer("acme"),
        nosecret: viewer("nosecret"),
      }),
      store,
      log,
    });
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await store.getWorkspace("acme")).toEqual({
      slug: "acme",
      role: "client",
      linearOrgId: "org-acme",
      routerUserId: "app-acme",
      test: true,
    });
    expect((await store.getWorkspace("markeye"))?.role).toBe("hub");
  });

  it("refuses a workspace where the router is not the app (MARKEYE-197)", async () => {
    const store = createMemoryStore();
    const log = recordingLog();
    const results = await recordWorkspaces({
      registry: testRegistry(),
      ports: fakePorts({
        markeye: viewer("markeye", false),
        acme: viewer("acme"),
        nosecret: viewer("nosecret"),
      }),
      store,
      log,
    });
    expect(results.find((r) => r.slug === "markeye")).toEqual({
      slug: "markeye",
      ok: false,
      errorClass: "GuardrailError",
    });
    expect(await store.getWorkspace("markeye")).toBeNull();
    expect(await store.getWorkspace("acme")).not.toBeNull();
  });

  it("keeps going when one workspace fails, and logs its error class", async () => {
    const store = createMemoryStore();
    const log = recordingLog();
    const results = await recordWorkspaces({
      registry: testRegistry(),
      ports: fakePorts({
        markeye: viewer("markeye"),
        acme: new AuthError("rejected"),
        nosecret: viewer("nosecret"),
      }),
      store,
      log,
    });
    expect(results.find((r) => r.slug === "acme")).toEqual({
      slug: "acme",
      ok: false,
      errorClass: "AuthError",
    });
    expect(results.find((r) => r.slug === "markeye")?.ok).toBe(true);
    expect(log.lines.find((l) => l.event === "bootstrap.workspace_failed")?.fields).toMatchObject({
      workspace: "acme",
      errorClass: "AuthError",
    });
  });

  it("does not hide programming errors", async () => {
    await expect(
      recordWorkspaces({
        registry: testRegistry(),
        ports: fakePorts({
          markeye: new TypeError("bug"),
          acme: viewer("acme"),
          nosecret: viewer("nosecret"),
        }),
        store: createMemoryStore(),
        log: recordingLog(),
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});
