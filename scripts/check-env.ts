/**
 * Checks `.env.example` against the env names the router uses. Run: `pnpm check:env`.
 *
 * Rules: every name has an empty value, no name is listed twice, every name is used, and every app,
 * client secret or webhook secret named in `config/workspaces.yaml` is listed. Values are never printed.
 */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { STATIC_ENV_NAMES } from "../src/domain/env-names.js";
import { envNamesOf, parseWorkspaces } from "../src/domain/registry.js";

export interface EnvLine {
  name: string;
  value: string;
  line: number;
}

/** Reads `NAME=value` lines; skips comments and blank lines. */
export function parseEnvExample(text: string): EnvLine[] {
  const lines: EnvLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const eq = trimmed.indexOf("=");
    const name = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim();
    const value = eq === -1 ? "" : trimmed.slice(eq + 1).trim();
    lines.push({ name, value, line: index + 1 });
  });
  return lines;
}

/** Env names of every workspace key and webhook secret, in file order. Uses the registry rules. */
export function workspaceEnvNames(workspacesYaml: string): string[] {
  return parseWorkspaces(workspacesYaml).flatMap(envNamesOf);
}

/** Returns a list of problems. An empty list means the check passed. */
export function checkEnv(envExample: string, workspacesYaml: string): string[] {
  const problems: string[] = [];
  const lines = parseEnvExample(envExample);
  const wanted = new Set<string>([...STATIC_ENV_NAMES, ...workspaceEnvNames(workspacesYaml)]);
  const seen = new Set<string>();

  for (const { name, value, line } of lines) {
    if (seen.has(name)) problems.push(`line ${line}: ${name} is listed twice`);
    seen.add(name);
    if (value !== "")
      problems.push(`line ${line}: ${name} has a value; .env.example holds names only`);
    if (!wanted.has(name)) problems.push(`line ${line}: ${name} is not used by the router`);
  }
  for (const name of wanted) {
    if (!seen.has(name)) problems.push(`${name} is missing from .env.example`);
  }
  return problems;
}

function main(): void {
  const problems = checkEnv(
    readFileSync(".env.example", "utf8"),
    readFileSync("config/workspaces.yaml", "utf8"),
  );
  if (problems.length > 0) {
    console.error("check-env failed:");
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log("check-env: ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
