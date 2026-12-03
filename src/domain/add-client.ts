/**
 * Add-client helpers (T18, R22). Pure: text in, text out.
 *
 * A new client gets three env names from its slug and one registry entry with `test: false`. The
 * new registry text is checked by the same loader as at start, so a bad entry never lands.
 */

import { ConfigError } from "./errors.js";
import { parseWorkspaces, type WorkspaceConfig } from "./registry.js";

const SLUG = /^[a-z][a-z0-9-]{0,39}$/;

export interface ClientEnvNames {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  /** Personal admin key, agent use only, for the webhook. Never in the registry or on Render. */
  adminKey: string;
}

export function clientEnvNames(slug: string): ClientEnvNames {
  if (!SLUG.test(slug)) {
    throw new ConfigError(
      `slug "${slug}" must be lowercase letters, digits or hyphens, starting with a letter`,
    );
  }
  const key = slug.toUpperCase().replace(/-/g, "_");
  return {
    clientId: `LINEAR_CLIENT_ID_${key}`,
    clientSecret: `LINEAR_CLIENT_SECRET_${key}`,
    webhookSecret: `LINEAR_WEBHOOK_SECRET_${key}`,
    adminKey: `LINEAR_KEY_${key}`,
  };
}

/** The registry text with one new client appended; checked by the loader. */
export function appendClientEntry(
  yamlText: string,
  slug: string,
): { text: string; workspaces: WorkspaceConfig[] } {
  const names = clientEnvNames(slug);
  if (parseWorkspaces(yamlText).some((w) => w.slug === slug)) {
    throw new ConfigError(`workspace "${slug}" is already in config/workspaces.yaml`);
  }
  const entry = [
    `  - slug: ${slug}`,
    "    role: client",
    `    client_id_env: ${names.clientId}`,
    `    client_secret_env: ${names.clientSecret}`,
    `    webhook_secret_env: ${names.webhookSecret}`,
    "    test: false",
    "",
  ].join("\n");
  const text = `${yamlText.replace(/\s*$/, "\n")}${entry}`;
  return { text, workspaces: parseWorkspaces(text) };
}

/** `.env.example` with the three new names (empty values), when they are missing. */
export function appendEnvExample(text: string, slug: string): string {
  const n = clientEnvNames(slug);
  const missing = [n.clientId, n.clientSecret, n.webhookSecret].filter(
    (name) => !new RegExp(`^${name}=`, "m").test(text),
  );
  if (missing.length === 0) return text;
  return `${text.replace(/\s*$/, "\n")}# ${slug} (client workspace, added by router:add-client).\n${missing.map((m) => `${m}=`).join("\n")}\n`;
}

/** `.env` text with one name set to a value: replaced in place, or added at the end. */
export function setEnvValue(text: string, name: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new ConfigError(`the value for ${name} must be one line`);
  const line = new RegExp(`^${name}=.*$`, "m");
  return line.test(text)
    ? text.replace(line, `${name}=${value}`)
    : `${text.replace(/\s*$/, "\n")}${name}=${value}\n`;
}
