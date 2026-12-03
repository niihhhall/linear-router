/**
 * Guardrail values from `config/guardrails.yaml`, checked against the limits in guardrails.md.
 *
 * You can tighten a value, never loosen it: a looser value is a ConfigError at start.
 */

import { z } from "zod";
import { checkWith, parseYamlText } from "./config-text.js";

/** The loosest allowed values. Must stay equal to `.kiro/steering/guardrails.md` (a test checks). */
export const GUARDRAIL_LIMITS = {
  maxWritesPerJob: 50,
  maxWritesPerHourPerWorkspace: 500,
  testMaxIssuesPerRun: 5,
  internalLabel: "internal",
  internalCommentPrefix: "[internal]",
} as const;

export interface Guardrails {
  maxWritesPerJob: number;
  maxWritesPerHourPerWorkspace: number;
  testMaxIssuesPerRun: number;
  internalLabel: string;
  internalCommentPrefix: string;
}

const cap = (max: number) =>
  z
    .number()
    .int("must be a whole number")
    .min(1, "must be at least 1")
    .max(max, `must be at most ${max} (guardrails.md); you can tighten, never loosen`);

const fixed = (value: string) => z.literal(value, { error: `must be "${value}" (guardrails.md)` });

const GuardrailsFile = z.strictObject({
  max_writes_per_job: cap(GUARDRAIL_LIMITS.maxWritesPerJob),
  max_writes_per_hour_per_workspace: cap(GUARDRAIL_LIMITS.maxWritesPerHourPerWorkspace),
  test_max_issues_per_run: cap(GUARDRAIL_LIMITS.testMaxIssuesPerRun),
  internal_label: fixed(GUARDRAIL_LIMITS.internalLabel),
  internal_comment_prefix: fixed(GUARDRAIL_LIMITS.internalCommentPrefix),
});

/** Parses and checks the guardrails file text. Throws ConfigError on any problem. */
export function parseGuardrails(text: string, source = "config/guardrails.yaml"): Guardrails {
  const file = checkWith(GuardrailsFile, parseYamlText(text, source), source);
  return {
    maxWritesPerJob: file.max_writes_per_job,
    maxWritesPerHourPerWorkspace: file.max_writes_per_hour_per_workspace,
    testMaxIssuesPerRun: file.test_max_issues_per_run,
    internalLabel: file.internal_label,
    internalCommentPrefix: file.internal_comment_prefix,
  };
}
