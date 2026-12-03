import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  appendClientEntry,
  appendEnvExample,
  clientEnvNames,
  setEnvValue,
} from "../../src/domain/add-client.js";
import { ConfigError } from "../../src/domain/errors.js";

const REAL = readFileSync("config/workspaces.yaml", "utf8");

describe("add-client helpers (T18, R22)", () => {
  it("names the env vars from the slug", () => {
    expect(clientEnvNames("acme-co")).toEqual({
      clientId: "LINEAR_CLIENT_ID_ACME_CO",
      clientSecret: "LINEAR_CLIENT_SECRET_ACME_CO",
      webhookSecret: "LINEAR_WEBHOOK_SECRET_ACME_CO",
      adminKey: "LINEAR_KEY_ACME_CO",
    });
    expect(() => clientEnvNames("Acme")).toThrow(ConfigError);
    expect(() => clientEnvNames("acme_co")).toThrow(ConfigError);
  });

  it("appends a client entry with test false that the loader accepts", () => {
    const { text, workspaces } = appendClientEntry(REAL, "acme");
    expect(text.startsWith(REAL.replace(/\s*$/, ""))).toBe(true);
    expect(workspaces.at(-1)).toMatchObject({
      slug: "acme",
      role: "client",
      test: false,
      webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_ACME",
    });
    expect(workspaces.map((w) => w.slug)).toEqual(["markeye", "especia", "acme"]);
  });

  it("refuses a slug that is already registered", () => {
    expect(() => appendClientEntry(REAL, "especia")).toThrow(/already/);
  });

  it("adds the env names to .env.example once, with no values", () => {
    const once = appendEnvExample("A=\n", "acme");
    expect(once).toContain(
      "LINEAR_CLIENT_ID_ACME=\nLINEAR_CLIENT_SECRET_ACME=\nLINEAR_WEBHOOK_SECRET_ACME=\n",
    );
    expect(appendEnvExample(once, "acme")).toBe(once);
  });

  it("sets one .env value in place or at the end, one line only", () => {
    expect(setEnvValue("A=1\nB=2\n", "A", "9")).toBe("A=9\nB=2\n");
    expect(setEnvValue("A=1", "C", "3")).toBe("A=1\nC=3\n");
    expect(() => setEnvValue("", "A", "x\ny")).toThrow(ConfigError);
  });
});
