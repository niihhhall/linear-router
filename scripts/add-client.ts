/**
 * Add a client workspace (T18, R22). Run on this PC:
 *
 *   pnpm router:add-client --slug <slug>            dry run: checks only, changes nothing
 *   pnpm router:add-client --slug <slug> --yes      makes the changes below
 *   pnpm router:add-client --slug <slug> --yes --render   also sets the env vars on Render
 *
 * Before: create the OAuth app `Workspace Router` in the client workspace (client credentials on)
 * and put LINEAR_CLIENT_ID_<SLUG> and LINEAR_CLIENT_SECRET_<SLUG> in `.env`.
 *
 * It checks the slug and env names, checks that the app token acts as the Workspace Router app in
 * a workspace not registered yet, creates or reuses the router webhook (needs an admin key
 * LINEAR_KEY_<SLUG> in `.env`, agent use only; without it the manual steps are printed), stores the
 * webhook secret in `.env`, adds the registry entry (`test: false`) and the env names in
 * `.env.example`. It never prints a secret. Commit and push the two config files afterwards.
 */

import { readFileSync, writeFileSync } from "node:fs";
import {
  appendClientEntry,
  appendEnvExample,
  clientEnvNames,
  setEnvValue,
} from "../src/domain/add-client.js";
import { ConfigError, RouterError } from "../src/domain/errors.js";
import { createRegistry } from "../src/domain/registry.js";
import { createLinearPorts } from "../src/services/linear.js";

const REGISTRY_FILE = "config/workspaces.yaml";
const ENV_EXAMPLE = ".env.example";
const ENV_FILE = ".env";
const ROUTER_URL = (
  process.env.ROUTER_PUBLIC_URL ?? "https://router-web-f0f7.onrender.com"
).replace(/\/$/, "");
/** router-web and router-worker (docs/render.md). */
const RENDER_SERVICES = ["srv-dc8p1m5g1s2s73alkfhg", "srv-dc8p1n29lscs738tqptg"];
const RESOURCE_TYPES = ["Issue", "Comment", "Project", "Document"];

interface Hook {
  id: string;
  url: string;
  secret: string | null;
  enabled: boolean;
}

interface Args {
  slug: string;
  yes: boolean;
  render: boolean;
}

export function parseArgs(argv: string[]): Args {
  const i = argv.indexOf("--slug");
  const slug = i >= 0 ? (argv[i + 1] ?? "") : "";
  if (!slug || slug.startsWith("--"))
    throw new ConfigError("usage: pnpm router:add-client --slug <slug> [--yes] [--render]");
  const render = argv.includes("--render");
  const yes = argv.includes("--yes");
  if (render && !yes) throw new ConfigError("--render changes Render, so it needs --yes");
  return { slug, yes, render };
}

const env = (name: string) => (process.env[name] ?? "").trim();

async function linearAdmin<T>(
  key: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: key },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length)
    throw new ConfigError(`Linear refused the admin key call (${res.status})`);
  if (!body.data)
    throw new ConfigError(`Linear gave no data for the admin key call (${res.status})`);
  return body.data;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const names = clientEnvNames(args.slug);
  const say = (line: string) => console.log(line);
  say(
    args.yes
      ? `Adding client "${args.slug}".`
      : `Dry run for client "${args.slug}" (nothing is changed).`,
  );

  // 1. Registry entry, checked by the loader.
  const { workspaces } = appendClientEntry(readFileSync(REGISTRY_FILE, "utf8"), args.slug);
  const missing = [names.clientId, names.clientSecret].filter((n) => env(n) === "");
  if (missing.length > 0)
    throw new ConfigError(
      `put ${missing.join(" and ")} in .env first (the Workspace Router app of that workspace)`,
    );
  say(`ok  env names ${names.clientId}, ${names.clientSecret} are set`);

  // 2. The app token acts as the Workspace Router app in a workspace that is not registered yet.
  const registry = createRegistry(workspaces, {
    ...process.env,
    [names.webhookSecret]: env(names.webhookSecret) || "pending",
  });
  const ports = createLinearPorts(registry);
  const viewer = await ports.forWorkspace(args.slug).viewer();
  if (!viewer.isApp)
    throw new ConfigError(
      "the client app token does not act as an app; check client credentials in the OAuth app",
    );
  for (const w of workspaces.filter((x) => x.slug !== args.slug)) {
    const other = await ports.forWorkspace(w.slug).viewer();
    if (other.organizationId === viewer.organizationId) {
      throw new ConfigError(
        `these credentials open the same workspace as "${w.slug}"; one client per workspace`,
      );
    }
  }
  say(`ok  the app acts as ${viewer.userName} in ${viewer.organizationName} (${viewer.urlKey})`);

  // 3. Webhook: created or reused with the admin key, or manual steps.
  const hookUrl = `${ROUTER_URL}/webhooks/linear/${args.slug}`;
  let secret = env(names.webhookSecret);
  const adminKey = env(names.adminKey);
  if (adminKey) {
    const list = await linearAdmin<{ webhooks: { nodes: Hook[] } }>(
      adminKey,
      "{ webhooks(first: 50) { nodes { id url secret enabled } } }",
    );
    let hook = list.webhooks.nodes.find((h) => h.url === hookUrl);
    if (!hook && args.yes) {
      const made = await linearAdmin<{ webhookCreate: { webhook: Hook | null } }>(
        adminKey,
        "mutation($input: WebhookCreateInput!) { webhookCreate(input: $input) { success webhook { id url secret enabled } } }",
        {
          input: {
            url: hookUrl,
            label: "Workspace Router",
            allPublicTeams: true,
            resourceTypes: RESOURCE_TYPES,
          },
        },
      );
      hook = made.webhookCreate.webhook ?? undefined;
      say(`ok  webhook created (${hook?.id})`);
    } else if (hook) {
      say(`ok  webhook already there (${hook.id}, enabled ${hook.enabled})`);
    } else {
      say(`--  webhook would be created: ${hookUrl}`);
    }
    if (hook?.secret) secret = hook.secret;
  } else if (!secret) {
    say(
      `--  no ${names.adminKey} in .env. In the client workspace: Settings, API, Webhooks, new webhook.`,
    );
    say(`    URL ${hookUrl}, all public teams, events Issues, Comments, Projects, Documents.`);
    say(`    Then put its signing secret in .env as ${names.webhookSecret} and run this again.`);
  }

  if (!args.yes) {
    say("Dry run done. Run again with --yes to make the changes.");
    return;
  }
  if (!secret)
    throw new ConfigError(`${names.webhookSecret} is still missing; create the webhook first`);

  // 4. Files: .env secret, registry entry, .env.example names.
  writeFileSync(ENV_FILE, setEnvValue(readFileSync(ENV_FILE, "utf8"), names.webhookSecret, secret));
  writeFileSync(
    REGISTRY_FILE,
    appendClientEntry(readFileSync(REGISTRY_FILE, "utf8"), args.slug).text,
  );
  writeFileSync(ENV_EXAMPLE, appendEnvExample(readFileSync(ENV_EXAMPLE, "utf8"), args.slug));
  say(`ok  ${names.webhookSecret} stored in .env; ${REGISTRY_FILE} and ${ENV_EXAMPLE} updated`);

  // 5. Render env vars (optional).
  if (args.render) {
    const renderKey = env("RENDER_API_KEY");
    if (!renderKey) throw new ConfigError("RENDER_API_KEY is missing in .env");
    for (const service of RENDER_SERVICES) {
      for (const name of [names.clientId, names.clientSecret, names.webhookSecret]) {
        const res = await fetch(`https://api.render.com/v1/services/${service}/env-vars/${name}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${renderKey}`, "content-type": "application/json" },
          body: JSON.stringify({ value: name === names.webhookSecret ? secret : env(name) }),
        });
        if (!res.ok) throw new ConfigError(`Render refused ${name} on ${service} (${res.status})`);
      }
    }
    say(`ok  env vars set on ${RENDER_SERVICES.length} Render services`);
  }
  say(
    "Next: commit and push config/workspaces.yaml and .env.example; Render redeploys and the router records the workspace.",
  );
}

if (process.argv[1]?.endsWith("add-client.ts")) {
  main().catch((err: unknown) => {
    console.error(
      err instanceof RouterError
        ? `${err.code}: ${err.message}\nFix: ${err.fixLine}`
        : `Error: ${err instanceof Error ? err.name : "unknown"}`,
    );
    process.exit(1);
  });
}
