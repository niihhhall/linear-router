/**
 * Live check against real Linear. Read-only. Never runs in CI (tech rule 10). Run: `pnpm test:live`.
 */

import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/services/config.js";
import { createLinearPorts } from "../../src/services/linear.js";

const { registry } = loadConfig();
const ports = createLinearPorts(registry);

describe("live: Linear viewer per workspace", () => {
  for (const workspace of registry.list()) {
    it(`${workspace.slug}: key works and opens its own workspace`, async () => {
      const viewer = await ports.forWorkspace(workspace.slug).viewer();
      expect(viewer.userId).not.toBe("");
      expect(viewer.organizationId).not.toBe("");
      // Print names only, never keys.
      console.log(
        `${workspace.slug}: ${viewer.organizationName} (${viewer.urlKey}), user ${viewer.userName}`,
      );
    });
  }

  it("each workspace opens a different organization", async () => {
    const ids = await Promise.all(
      registry.list().map(async (w) => (await ports.forWorkspace(w.slug).viewer()).organizationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
