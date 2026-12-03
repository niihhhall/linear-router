/** Loads `config/workspaces.yaml`, `config/guardrails.yaml` and env into a registry and guardrails. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError } from "../domain/errors.js";
import { type Guardrails, parseGuardrails } from "../domain/guardrails.js";
import {
  createRegistry,
  type EnvSource,
  parseWorkspaces,
  type Registry,
} from "../domain/registry.js";

export interface LoadedConfig {
  registry: Registry;
  guardrails: Guardrails;
}

export interface LoadOptions {
  /** Repo root that holds the `config/` folder. Default: the current folder. */
  root?: string;
  /** Env values. Default: `process.env`. */
  env?: EnvSource;
}

function readConfigFile(root: string, relativePath: string): string {
  try {
    return readFileSync(join(root, relativePath), "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new ConfigError(`${relativePath} is missing`);
    throw new ConfigError(`${relativePath} cannot be read (${code ?? "unknown error"})`);
  }
}

/** Reads and checks both config files. Throws ConfigError on any problem (fail closed). */
export function loadConfig(options: LoadOptions = {}): LoadedConfig {
  const root = options.root ?? process.cwd();
  const env = options.env ?? process.env;
  const workspacesPath = "config/workspaces.yaml";
  const guardrailsPath = "config/guardrails.yaml";
  const workspaces = parseWorkspaces(readConfigFile(root, workspacesPath), workspacesPath);
  const guardrails = parseGuardrails(readConfigFile(root, guardrailsPath), guardrailsPath);
  return { registry: createRegistry(workspaces, env), guardrails };
}
