import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError, GuardrailError } from "../../src/domain/errors.js";
import { createRegistry, parseWorkspaces } from "../../src/domain/registry.js";

const FIXTURE = readFileSync("tests/fixtures/workspaces.yaml", "utf8");

const SECRET_HUB_KEY = "lin_api_HUBSECRETVALUE123";
const SECRET_ACME_KEY = "lin_api_ACMESECRETVALUE456";

const fullEnv = {
  LINEAR_KEY_MARKEYE: SECRET_HUB_KEY,
  LINEAR_WEBHOOK_SECRET_MARKEYE: "hub-webhook-secret",
  LINEAR_KEY_ACME: ` ${SECRET_ACME_KEY} `,
  LINEAR_WEBHOOK_SECRET_ACME: "acme-webhook-secret",
  LINEAR_KEY_BETA_CO: "lin_api_BETASECRET789",
  LINEAR_WEBHOOK_SECRET_BETA_CO: "",
};

function yamlWith(workspaces: string): string {
  return `workspaces:\n${workspaces}`;
}

function entry(slug: string, role: string, key: string, secret: string, test = false): string {
  return [
    `  - slug: ${slug}`,
    `    role: ${role}`,
    `    api_key_env: ${key}`,
    `    webhook_secret_env: ${secret}`,
    `    test: ${test}`,
    "",
  ].join("\n");
}

const HUB = entry("markeye", "hub", "LINEAR_KEY_MARKEYE", "LINEAR_WEBHOOK_SECRET_MARKEYE");

describe("parseWorkspaces", () => {
  it("reads every workspace in file order (R1)", () => {
    expect(parseWorkspaces(FIXTURE)).toEqual([
      {
        slug: "markeye",
        role: "hub",
        apiKeyEnv: "LINEAR_KEY_MARKEYE",
        webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_MARKEYE",
        test: false,
      },
      {
        slug: "acme",
        role: "client",
        apiKeyEnv: "LINEAR_KEY_ACME",
        webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_ACME",
        test: true,
      },
      {
        slug: "beta-co",
        role: "client",
        apiKeyEnv: "LINEAR_KEY_BETA_CO",
        webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_BETA_CO",
        test: false,
      },
    ]);
  });

  it("reads the committed config/workspaces.yaml", () => {
    const list = parseWorkspaces(readFileSync("config/workspaces.yaml", "utf8"));
    expect(list.map((w) => w.slug)).toEqual(["markeye", "especia"]);
  });

  const bad: Array<[string, string, RegExp]> = [
    ["invalid YAML", "workspaces: [unclosed", /config\/workspaces\.yaml/],
    ["an empty list", "workspaces: []", /at least one/i],
    [
      "no hub",
      yamlWith(entry("acme", "client", "LINEAR_KEY_ACME", "LINEAR_WEBHOOK_SECRET_ACME")),
      /exactly one hub/,
    ],
    [
      "two hubs",
      yamlWith(HUB + entry("other", "hub", "LINEAR_KEY_OTHER", "LINEAR_WEBHOOK_SECRET_OTHER")),
      /exactly one hub/,
    ],
    [
      "a duplicate slug",
      yamlWith(HUB + entry("markeye", "client", "LINEAR_KEY_X", "LINEAR_WEBHOOK_SECRET_X")),
      /slug "markeye" is listed twice/,
    ],
    [
      "a slug with capitals",
      yamlWith(HUB + entry("Acme", "client", "LINEAR_KEY_ACME", "LINEAR_WEBHOOK_SECRET_ACME")),
      /slug/,
    ],
    [
      "a lowercase env name",
      yamlWith(HUB + entry("acme", "client", "linear_key_acme", "LINEAR_WEBHOOK_SECRET_ACME")),
      /api_key_env/,
    ],
    [
      "an env name shared by two workspaces",
      yamlWith(HUB + entry("acme", "client", "LINEAR_KEY_MARKEYE", "LINEAR_WEBHOOK_SECRET_ACME")),
      /LINEAR_KEY_MARKEYE is used by more than one workspace/,
    ],
    [
      "the same env name for key and secret",
      yamlWith(HUB + entry("acme", "client", "LINEAR_KEY_ACME", "LINEAR_KEY_ACME")),
      /LINEAR_KEY_ACME is used by more than one/,
    ],
    [
      "an unknown role",
      yamlWith(HUB + entry("acme", "partner", "LINEAR_KEY_ACME", "LINEAR_WEBHOOK_SECRET_ACME")),
      /role/,
    ],
    ["a misspelled field", `${yamlWith(HUB)}    tset: true\n`, /tset/],
  ];

  for (const [what, text, message] of bad) {
    it(`rejects ${what} with ConfigError`, () => {
      expect(() => parseWorkspaces(text)).toThrow(ConfigError);
      expect(() => parseWorkspaces(text)).toThrow(message);
    });
  }
});

describe("createRegistry", () => {
  const workspaces = parseWorkspaces(FIXTURE);

  it("lists workspaces and finds the hub", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(registry.list().map((w) => w.slug)).toEqual(["markeye", "acme", "beta-co"]);
    expect(registry.hub().slug).toBe("markeye");
    expect(registry.get("acme").role).toBe("client");
  });

  it("returns copies, so callers cannot change the registry", () => {
    const registry = createRegistry(workspaces, fullEnv);
    const listed = registry.list();
    listed.pop();
    (registry.get("acme") as { test: boolean }).test = false;
    expect(registry.list()).toHaveLength(3);
    expect(registry.get("acme").test).toBe(true);
  });

  it("returns the trimmed key of the asked workspace only", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(registry.apiKey("acme")).toBe(SECRET_ACME_KEY);
    expect(registry.apiKey("markeye")).toBe(SECRET_HUB_KEY);
    expect(registry.webhookSecret("acme")).toBe("acme-webhook-secret");
  });

  it("fails closed on an unknown workspace (R2)", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(() => registry.get("nobody")).toThrow(ConfigError);
    expect(() => registry.apiKey("nobody")).toThrow(/unknown workspace "nobody"/);
    expect(() => registry.webhookSecret("nobody")).toThrow(ConfigError);
  });

  it("fails closed on a missing key and never falls back to another key (R2)", () => {
    const registry = createRegistry(workspaces, { LINEAR_KEY_MARKEYE: SECRET_HUB_KEY });
    expect(() => registry.apiKey("acme")).toThrow(ConfigError);
    expect(() => registry.apiKey("acme")).toThrow(/LINEAR_KEY_ACME is empty or missing/);
  });

  it("fails closed on an empty webhook secret (R2)", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(() => registry.webhookSecret("beta-co")).toThrow(
      /LINEAR_WEBHOOK_SECRET_BETA_CO is empty or missing/,
    );
  });

  it("reads env when created, so later env changes do not leak in", () => {
    const env: Record<string, string> = { LINEAR_KEY_MARKEYE: SECRET_HUB_KEY };
    const registry = createRegistry(workspaces, env);
    env.LINEAR_KEY_ACME = SECRET_ACME_KEY;
    expect(() => registry.apiKey("acme")).toThrow(ConfigError);
  });

  it("never puts a key value into an error message", () => {
    const registry = createRegistry(workspaces, { LINEAR_KEY_MARKEYE: SECRET_HUB_KEY });
    const messages: string[] = [];
    for (const call of [
      () => registry.apiKey("acme"),
      () => registry.apiKey("nobody"),
      () => registry.webhookSecret("markeye"),
      () => registry.get("nobody"),
    ]) {
      try {
        call();
      } catch (err) {
        messages.push(String((err as Error).message));
      }
    }
    expect(messages).toHaveLength(4);
    for (const message of messages) {
      expect(message).not.toContain(SECRET_HUB_KEY);
      expect(message).not.toContain("SECRETVALUE");
    }
  });
});

describe("test mode (R19)", () => {
  const workspaces = parseWorkspaces(FIXTURE);

  it("is off when ROUTER_TEST_MODE is empty, missing or 0", () => {
    expect(createRegistry(workspaces, {}).isTestMode()).toBe(false);
    expect(createRegistry(workspaces, { ROUTER_TEST_MODE: "" }).isTestMode()).toBe(false);
    expect(createRegistry(workspaces, { ROUTER_TEST_MODE: "0" }).isTestMode()).toBe(false);
  });

  it("is on when ROUTER_TEST_MODE is 1", () => {
    expect(createRegistry(workspaces, { ROUTER_TEST_MODE: "1" }).isTestMode()).toBe(true);
  });

  it("rejects any other value, so a typo cannot turn test mode off", () => {
    expect(() => createRegistry(workspaces, { ROUTER_TEST_MODE: "yes" })).toThrow(ConfigError);
    expect(() => createRegistry(workspaces, { ROUTER_TEST_MODE: "true" })).toThrow(
      /ROUTER_TEST_MODE/,
    );
  });

  it("allows writes only to test workspaces while on", () => {
    const registry = createRegistry(workspaces, { ROUTER_TEST_MODE: "1" });
    expect(() => registry.assertWriteAllowed("acme")).not.toThrow();
    expect(() => registry.assertWriteAllowed("beta-co")).toThrow(GuardrailError);
    expect(() => registry.assertWriteAllowed("markeye")).toThrow(/test mode/);
  });

  it("allows writes to every known workspace while off", () => {
    const registry = createRegistry(workspaces, { ROUTER_TEST_MODE: "0" });
    for (const slug of ["markeye", "acme", "beta-co"]) {
      expect(() => registry.assertWriteAllowed(slug)).not.toThrow();
    }
  });

  it("fails closed on an unknown workspace in both modes", () => {
    expect(() => createRegistry(workspaces, {}).assertWriteAllowed("nobody")).toThrow(ConfigError);
    expect(() =>
      createRegistry(workspaces, { ROUTER_TEST_MODE: "1" }).assertWriteAllowed("nobody"),
    ).toThrow(ConfigError);
  });
});
