/**
 * Workspace registry: which Linear workspaces exist and which env vars hold their secrets (R1, R2).
 *
 * The router acts as the Linear OAuth app `Workspace Router` in each workspace (MARKEYE-197), so each
 * workspace names its app client id and secret, never a personal API key.
 *
 * Fails closed: an unknown workspace or an empty id or secret is a ConfigError that names the env
 * var, never its value, and the registry never falls back to another workspace's credentials.
 */

import { z } from "zod";
import { checkWith, parseYamlText } from "./config-text.js";
import { ConfigError, GuardrailError } from "./errors.js";

export type WorkspaceRole = "hub" | "client";

export interface WorkspaceConfig {
  slug: string;
  role: WorkspaceRole;
  clientIdEnv: string;
  clientSecretEnv: string;
  webhookSecretEnv: string;
  test: boolean;
  /** Client only (T20, R24): hub repos copied to this client's repos, `owner/name`. */
  github?: RepoPair[];
}

export interface RepoPair {
  hubRepo: string;
  clientRepo: string;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

/** OAuth app client id and secret of one workspace. */
export interface AppCredentials {
  clientId: string;
  clientSecret: string;
}

export interface Registry {
  /** All workspaces in file order. */
  list(): WorkspaceConfig[];
  /** One workspace. Unknown slug: ConfigError. */
  get(slug: string): WorkspaceConfig;
  /** The one hub workspace. */
  hub(): WorkspaceConfig;
  /** The OAuth app credentials of this workspace only. Empty or missing: ConfigError. */
  appCredentials(slug: string): AppCredentials;
  /** The webhook signing secret of this workspace only. Empty or missing: ConfigError. */
  webhookSecret(slug: string): string;
  /** True when `ROUTER_TEST_MODE=1`. */
  isTestMode(): boolean;
  /**
   * Test mode on: writes go only to workspaces with `test: true`, or to the hub inside the hub
   * project named exactly `Router Test` (scope). Else GuardrailError. Test mode off: always allowed.
   */
  assertWriteAllowed(slug: string, scope?: WriteScope): void;
}

/** The one hub project test mode lets the router write into (operator default, 2026-12-03). */
export const TEST_HUB_PROJECT_NAME = "Router Test";

/** Where a write lands, for the test mode hub rule. */
export interface WriteScope {
  /** Name of the hub project the write lands in, as read from Linear; null when not inside one. */
  hubProjectName: string | null;
}

const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
/** A GitHub repo as `owner/name` (T20, R24). */
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const TEST_MODE_ENV = "ROUTER_TEST_MODE";

const envName = z
  .string()
  .regex(ENV_NAME, "must be an env var name in CAPS, for example LINEAR_CLIENT_ID_ACME");

const WorkspacesFile = z.strictObject({
  workspaces: z
    .array(
      z.strictObject({
        slug: z
          .string()
          .regex(SLUG, "must be lowercase letters, digits or hyphens, starting with a letter"),
        role: z.enum(["hub", "client"]),
        client_id_env: envName,
        client_secret_env: envName,
        webhook_secret_env: envName,
        test: z.boolean(),
        github: z
          .array(
            z.strictObject({
              hub_repo: z
                .string()
                .regex(REPO, "must be owner/name, for example niihhhall/acme-app"),
              client_repo: z.string().regex(REPO, "must be owner/name, for example acme/acme-app"),
            }),
          )
          .optional(),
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
  const workspaces: WorkspaceConfig[] = file.workspaces.map((w) => {
    const ws: WorkspaceConfig = {
      slug: w.slug,
      role: w.role,
      clientIdEnv: w.client_id_env,
      clientSecretEnv: w.client_secret_env,
      webhookSecretEnv: w.webhook_secret_env,
      test: w.test,
    };
    if (w.github) {
      if (w.role !== "client") {
        throw new ConfigError(
          `${source}: github repos belong to a client workspace, not "${w.slug}"`,
        );
      }
      ws.github = w.github.map((g) => ({ hubRepo: g.hub_repo, clientRepo: g.client_repo }));
    }
    return ws;
  });
  // One hub repo goes to one client only (one client per link, never client A into client B).
  const hubRepos = new Set<string>();
  for (const g of workspaces.flatMap((w) => w.github ?? [])) {
    const key = g.hubRepo.toLowerCase();
    if (hubRepos.has(key))
      throw new ConfigError(`${source}: hub repo ${g.hubRepo} is listed for more than one client`);
    hubRepos.add(key);
  }

  const slugs = new Set<string>();
  const envNames = new Set<string>();
  for (const w of workspaces) {
    if (slugs.has(w.slug)) throw new ConfigError(`${source}: slug "${w.slug}" is listed twice`);
    slugs.add(w.slug);
    for (const name of envNamesOf(w)) {
      // A shared env name would let one workspace use another workspace's credentials.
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

/** Every env var name a workspace uses, in a fixed order. */
export function envNamesOf(w: WorkspaceConfig): string[] {
  return [w.clientIdEnv, w.clientSecretEnv, w.webhookSecretEnv];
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
    for (const name of envNamesOf(w)) {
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
    list: () => workspaces.map((w) => structuredClone(find(w.slug))),
    get: (slug) => structuredClone(find(slug)),
    hub: () => {
      const hub = [...bySlug.values()].find((w) => w.role === "hub");
      if (!hub) throw new ConfigError("no hub workspace in config/workspaces.yaml");
      return { ...hub };
    },
    appCredentials: (slug) => ({
      clientId: secret(slug, (w) => w.clientIdEnv),
      clientSecret: secret(slug, (w) => w.clientSecretEnv),
    }),
    webhookSecret: (slug) => secret(slug, (w) => w.webhookSecretEnv),
    isTestMode: () => testMode,
    assertWriteAllowed: (slug, scope) => {
      const w = find(slug);
      if (!testMode || w.test) return;
      if (w.role === "hub" && scope?.hubProjectName === TEST_HUB_PROJECT_NAME) return;
      throw new GuardrailError(
        w.role === "hub"
          ? `test mode is on: writes to workspace "${slug}" are allowed only in the hub project "${TEST_HUB_PROJECT_NAME}"`
          : `test mode is on: writes to workspace "${slug}" are blocked (test: false)`,
      );
    },
  };
}
