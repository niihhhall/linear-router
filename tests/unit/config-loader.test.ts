import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "../../src/domain/errors.js";
import { loadConfig } from "../../src/services/config.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "router-config-"));
  mkdirSync(join(root, "config"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function copyRepoConfig(): void {
  copyFileSync("config/workspaces.yaml", join(root, "config/workspaces.yaml"));
  copyFileSync("config/guardrails.yaml", join(root, "config/guardrails.yaml"));
}

describe("loadConfig", () => {
  it("loads the registry and guardrails from the config folder", () => {
    copyRepoConfig();
    const { registry, guardrails } = loadConfig({
      root,
      env: {
        LINEAR_CLIENT_ID_MARKEYE: "hub-id",
        LINEAR_CLIENT_SECRET_MARKEYE: "hub-secret",
        ROUTER_TEST_MODE: "1",
      },
    });
    expect(registry.hub().slug).toBe("markeye");
    expect(registry.appCredentials("markeye")).toEqual({
      clientId: "hub-id",
      clientSecret: "hub-secret",
    });
    expect(registry.isTestMode()).toBe(true);
    expect(guardrails.maxWritesPerJob).toBe(50);
  });

  it("loads the repo config by default", () => {
    const { registry } = loadConfig({ env: {} });
    expect(registry.list().map((w) => w.slug)).toContain("especia");
  });

  it("fails with ConfigError naming the missing file", () => {
    copyRepoConfig();
    rmSync(join(root, "config/guardrails.yaml"));
    expect(() => loadConfig({ root, env: {} })).toThrow(ConfigError);
    expect(() => loadConfig({ root, env: {} })).toThrow(/config\/guardrails\.yaml is missing/);
  });

  it("fails with ConfigError naming the file with bad YAML", () => {
    copyRepoConfig();
    writeFileSync(join(root, "config/workspaces.yaml"), "workspaces: [");
    expect(() => loadConfig({ root, env: {} })).toThrow(/config\/workspaces\.yaml/);
  });
});
