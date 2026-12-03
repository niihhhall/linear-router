import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError, GuardrailError } from "../../src/domain/errors.js";
import { createRegistry, parseWorkspaces } from "../../src/domain/registry.js";

const FIXTURE = readFileSync("tests/fixtures/workspaces.yaml", "utf8");

const HUB_SECRET = "hub-client-SECRETVALUE123";
const ACME_SECRET = "acme-client-SECRETVALUE456";

const fullEnv = {
  LINEAR_CLIENT_ID_MARKEYE: "hub-client-id",
  LINEAR_CLIENT_SECRET_MARKEYE: HUB_SECRET,
  LINEAR_WEBHOOK_SECRET_MARKEYE: "hub-webhook-secret",
  LINEAR_CLIENT_ID_ACME: " acme-client-id ",
  LINEAR_CLIENT_SECRET_ACME: ` ${ACME_SECRET} `,
  LINEAR_WEBHOOK_SECRET_ACME: "acme-webhook-secret",
  LINEAR_CLIENT_ID_BETA_CO: "beta-client-id",
  LINEAR_CLIENT_SECRET_BETA_CO: "beta-client-SECRETVALUE789",
  LINEAR_WEBHOOK_SECRET_BETA_CO: "",
};

function yamlWith(workspaces: string): string {
  return `workspaces:\n${workspaces}`;
}

interface EntryEnv {
  id?: string;
  secret?: string;
  webhook?: string;
}

function entry(slug: string, role: string, env: EntryEnv = {}, test = false): string {
  const suffix = slug.toUpperCase().replace(/-/g, "_");
  return [
    `  - slug: ${slug}`,
    `    role: ${role}`,
    `    client_id_env: ${env.id ?? `LINEAR_CLIENT_ID_${suffix}`}`,
    `    client_secret_env: ${env.secret ?? `LINEAR_CLIENT_SECRET_${suffix}`}`,
    `    webhook_secret_env: ${env.webhook ?? `LINEAR_WEBHOOK_SECRET_${suffix}`}`,
    `    test: ${test}`,
    "",
  ].join("\n");
}

const HUB = entry("markeye", "hub");

describe("parseWorkspaces", () => {
  it("reads every workspace in file order (R1)", () => {
    expect(parseWorkspaces(FIXTURE)).toEqual([
      {
        slug: "markeye",
        role: "hub",
        clientIdEnv: "LINEAR_CLIENT_ID_MARKEYE",
        clientSecretEnv: "LINEAR_CLIENT_SECRET_MARKEYE",
        webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_MARKEYE",
        test: false,
      },
      {
        slug: "acme",
        role: "client",
        clientIdEnv: "LINEAR_CLIENT_ID_ACME",
        clientSecretEnv: "LINEAR_CLIENT_SECRET_ACME",
        webhookSecretEnv: "LINEAR_WEBHOOK_SECRET_ACME",
        test: true,
      },
      {
        slug: "beta-co",
        role: "client",
        clientIdEnv: "LINEAR_CLIENT_ID_BETA_CO",
        clientSecretEnv: "LINEAR_CLIENT_SECRET_BETA_CO",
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
    ["no hub", yamlWith(entry("acme", "client")), /exactly one hub/],
    ["two hubs", yamlWith(HUB + entry("other", "hub")), /exactly one hub/],
    [
      "a duplicate slug",
      yamlWith(
        HUB + entry("markeye", "client", { id: "X_ID", secret: "X_SECRET", webhook: "X_HOOK" }),
      ),
      /slug "markeye" is listed twice/,
    ],
    ["a slug with capitals", yamlWith(HUB + entry("Acme", "client")), /slug/],
    [
      "a lowercase env name",
      yamlWith(HUB + entry("acme", "client", { id: "linear_client_id_acme" })),
      /client_id_env/,
    ],
    [
      "an env name shared by two workspaces",
      yamlWith(HUB + entry("acme", "client", { secret: "LINEAR_CLIENT_SECRET_MARKEYE" })),
      /LINEAR_CLIENT_SECRET_MARKEYE is used by more than one workspace/,
    ],
    [
      "the same env name for two fields",
      yamlWith(HUB + entry("acme", "client", { id: "ACME_SAME", secret: "ACME_SAME" })),
      /ACME_SAME is used by more than one/,
    ],
    ["an unknown role", yamlWith(HUB + entry("acme", "partner")), /role/],
    ["a misspelled field", `${yamlWith(HUB)}    tset: true\n`, /tset/],
    [
      "the old personal key field",
      yamlWith(
        HUB.replace("    test: false", "    api_key_env: LINEAR_KEY_MARKEYE\n    test: false"),
      ),
      /api_key_env/,
    ],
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

  it("returns the trimmed app credentials of the asked workspace only", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(registry.appCredentials("acme")).toEqual({
      clientId: "acme-client-id",
      clientSecret: ACME_SECRET,
    });
    expect(registry.appCredentials("markeye")).toEqual({
      clientId: "hub-client-id",
      clientSecret: HUB_SECRET,
    });
    expect(registry.webhookSecret("acme")).toBe("acme-webhook-secret");
  });

  it("fails closed on an unknown workspace (R2)", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(() => registry.get("nobody")).toThrow(ConfigError);
    expect(() => registry.appCredentials("nobody")).toThrow(/unknown workspace "nobody"/);
    expect(() => registry.webhookSecret("nobody")).toThrow(ConfigError);
  });

  it("fails closed on a missing client id or secret and never falls back (R2)", () => {
    const onlyHub = {
      LINEAR_CLIENT_ID_MARKEYE: "hub-client-id",
      LINEAR_CLIENT_SECRET_MARKEYE: HUB_SECRET,
      LINEAR_CLIENT_ID_ACME: "acme-client-id",
    };
    const registry = createRegistry(workspaces, onlyHub);
    expect(() => registry.appCredentials("acme")).toThrow(ConfigError);
    expect(() => registry.appCredentials("acme")).toThrow(
      /LINEAR_CLIENT_SECRET_ACME is empty or missing/,
    );
    expect(() => registry.appCredentials("beta-co")).toThrow(
      /LINEAR_CLIENT_ID_BETA_CO is empty or missing/,
    );
  });

  it("fails closed on an empty webhook secret (R2)", () => {
    const registry = createRegistry(workspaces, fullEnv);
    expect(() => registry.webhookSecret("beta-co")).toThrow(
      /LINEAR_WEBHOOK_SECRET_BETA_CO is empty or missing/,
    );
  });

  it("reads env when created, so later env changes do not leak in", () => {
    const env: Record<string, string> = { LINEAR_CLIENT_ID_ACME: "acme-client-id" };
    const registry = createRegistry(workspaces, env);
    env.LINEAR_CLIENT_SECRET_ACME = ACME_SECRET;
    expect(() => registry.appCredentials("acme")).toThrow(ConfigError);
  });

  it("never puts a secret value into an error message", () => {
    const registry = createRegistry(workspaces, {
      LINEAR_CLIENT_ID_MARKEYE: "hub-client-id",
      LINEAR_CLIENT_SECRET_MARKEYE: HUB_SECRET,
    });
    const messages: string[] = [];
    for (const call of [
      () => registry.appCredentials("acme"),
      () => registry.appCredentials("nobody"),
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
      expect(message).not.toContain(HUB_SECRET);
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

  it("allows hub writes only inside the hub project named exactly Router Test while on", () => {
    const registry = createRegistry(workspaces, { ROUTER_TEST_MODE: "1" });
    expect(() =>
      registry.assertWriteAllowed("markeye", { hubProjectName: "Router Test" }),
    ).not.toThrow();
    for (const name of ["router test", " Router Test", "Router Test ", "Other", null]) {
      expect(() => registry.assertWriteAllowed("markeye", { hubProjectName: name })).toThrow(
        GuardrailError,
      );
    }
    expect(() => registry.assertWriteAllowed("markeye")).toThrow(/Router Test/);
  });

  it("never lets the Router Test scope open a client workspace without test: true", () => {
    const registry = createRegistry(workspaces, { ROUTER_TEST_MODE: "1" });
    expect(() => registry.assertWriteAllowed("beta-co", { hubProjectName: "Router Test" })).toThrow(
      GuardrailError,
    );
    expect(() => registry.assertWriteAllowed("acme", { hubProjectName: null })).not.toThrow();
    expect(() => registry.assertWriteAllowed("nobody", { hubProjectName: "Router Test" })).toThrow(
      ConfigError,
    );
  });

  it("ignores the scope while off", () => {
    const registry = createRegistry(workspaces, {});
    expect(() => registry.assertWriteAllowed("markeye", { hubProjectName: "Other" })).not.toThrow();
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
