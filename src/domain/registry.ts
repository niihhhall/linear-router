/**
 * Workspace registry: which Linear workspaces exist and which env vars hold their secrets (R1, R2).
 *
 * Fails closed: an unknown workspace or an empty key or secret is a ConfigError that names the env
 * var, never its value, and the registry never falls back to another workspace's key.
 */

import { z } from "zod";
import { checkWith, parseYamlText } from "./config-text.js";
import { ConfigError, GuardrailError } from "./errors.js";

export type WorkspaceRole = "hub" | "client";

export interface WorkspaceConfig {
  slug: string;
  role: WorkspaceRole;
  apiKeyEnv: string;
  webhookSecretEnv: string;
  test: boolean;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface Registry {
  /** All workspaces in file order. */
  list(): WorkspaceConfig[];
  /** One workspace. Unknown slug: ConfigError. */
  get(slug: string): WorkspaceConfig;
  /** The one hub workspace. */
  hub(): WorkspaceConfig;
  /** The Linear API key of this workspace only. Empty or missing: ConfigError. */
  apiKey(slug: string): string;
  /** The webhook signing secret of this workspace only. Empty or missing: ConfigError. */
  webhookSecret(slug: string): string;
  /** True when `ROUTER_TEST_MODE=1`. */
  isTestMode(): boolean;
  /** Test mode on: only workspaces with `test: true` may be written. Else GuardrailError. */
  assertWriteAllowed(slug: string): void;
}

const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const TEST_MODE_ENV = "ROUTER_TEST_MODE";

const envName = z
  .string()
  .regex(ENV_NAME, "must be an env var name in CAPS, for example LINEAR_KEY_ACME");

const WorkspacesFile = z.strictObject({
  workspaces: z
    .array(
      z.strictObject({
        slug: z
          .string()
          .regex(SLUG, "must be lowercase letters, digits or hyphens, starting with a letter"),
        role: z.enum(["hub", "client"]),
        api_key_env: envName,
        webhook_secret_env: envName,
        test: z.boolean(),
      }),
    )
    .min(1, "list at least one workspace"),
});

/** Parses and checks the registry file text. Throws ConfigError on any problem. */
export function parseWorkspaces(
  text: string,
  source = "config/workspaces.yaml",
): WorkspaceConfig[] {
  const file = checkWith(WorkspacesFile, parseYamlText(text, source), source);
  const workspaces: WorkspaceConfig[] = file.workspaces.map((w) => ({
    slug: w.slug,
    role: w.role,
    apiKeyEnv: w.api_key_env,
    webhookSecretEnv: w.webhook_secret_env,
    test: w.test,
  }));

  const slugs = new Set<string>();
  const envNames = new Set<string>();
  for (const w of workspaces) {
    if (slugs.has(w.slug)) throw new ConfigError(`${source}: slug "${w.slug}" is listed twice`);
    slugs.add(w.slug);
    for (const name of [w.apiKeyEnv, w.webhookSecretEnv]) {
      // A shared env name would let one workspace use another workspace's key.
      if (envNames.has(name)) {
        throw new ConfigError(`${source}: ${name} is used by more than one workspace or field`);
      }
      envNames.add(name);
    }
  }
  const hubs = workspaces.filter((w) => w.role === "hub").length;
  if (hubs !== 1) throw new ConfigError(`${source}: there must be exactly one hub, found ${hubs}`);
  return workspaces;
}

function readTestMode(env: EnvSource): boolean {
  const raw = (env[TEST_MODE_ENV] ?? "").trim();
  if (raw === "" || raw === "0") return false;
  if (raw === "1") return true;
  throw new ConfigError(`${TEST_MODE_ENV} must be empty, 0 or 1`);
}

/** Builds a registry. Reads the env values it needs once, so later env changes have no effect. */
export function createRegistry(workspaces: readonly WorkspaceConfig[], env: EnvSource): Registry {
  const bySlug = new Map(workspaces.map((w) => [w.slug, { ...w }]));
  const values = new Map<string, string>();
  for (const w of workspaces) {
    for (const name of [w.apiKeyEnv, w.webhookSecretEnv]) {
      const value = (env[name] ?? "").trim();
      if (value !== "") values.set(name, value);
    }
  }
  const testMode = readTestMode(env);

  const find = (slug: string): WorkspaceConfig => {
    const found = bySlug.get(slug);
    if (!found)
      throw new ConfigError(`unknown workspace "${slug}"; add it to config/workspaces.yaml`);
    return found;
  };

  const secret = (slug: string, pick: (w: WorkspaceConfig) => string): string => {
    const name = pick(find(slug));
    const value = values.get(name);
    if (value === undefined) {
      throw new ConfigError(`${name} is empty or missing for workspace "${slug}"`);
    }
    return value;
  };

  return {
    list: () => workspaces.map((w) => ({ ...find(w.slug) })),
    get: (slug) => ({ ...find(slug) }),
    hub: () => {
      const hub = [...bySlug.values()].find((w) => w.role === "hub");
      if (!hub) throw new ConfigError("no hub workspace in config/workspaces.yaml");
      return { ...hub };
    },
    apiKey: (slug) => secret(slug, (w) => w.apiKeyEnv),
    webhookSecret: (slug) => secret(slug, (w) => w.webhookSecretEnv),
    isTestMode: () => testMode,
    assertWriteAllowed: (slug) => {
      const w = find(slug);
      if (testMode && !w.test) {
        throw new GuardrailError(
          `test mode is on: writes to workspace "${slug}" are blocked (test: false)`,
        );
      }
    },
  };
}
