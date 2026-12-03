/** Shared helpers to turn config file text into checked values. Errors name the file, never values. */

import { parse } from "yaml";
import type { z } from "zod";
import { ConfigError } from "./errors.js";

/** Parses YAML text; a syntax error becomes a ConfigError that names the file. */
export function parseYamlText(text: string, source: string): unknown {
  try {
    return parse(text);
  } catch (err) {
    const first = err instanceof Error ? (err.message.split("\n")[0] ?? "") : "";
    throw new ConfigError(`${source}: invalid YAML (${first})`);
  }
}

/** Checks a value with a zod schema; every problem becomes one line of a ConfigError. */
export function checkWith<T>(schema: z.ZodType<T>, value: unknown, source: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "(top)";
    return `${where}: ${issue.message}`;
  });
  throw new ConfigError(`${source}: ${lines.join("; ")}`);
}
