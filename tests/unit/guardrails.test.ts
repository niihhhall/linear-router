import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../../src/domain/errors.js";
import { GUARDRAIL_LIMITS, parseGuardrails } from "../../src/domain/guardrails.js";

const BASE = {
  max_writes_per_job: 50,
  max_writes_per_hour_per_workspace: 500,
  test_max_issues_per_run: 5,
  internal_label: "internal",
  internal_comment_prefix: '"[internal]"',
};

function yamlOf(values: Record<string, string | number>): string {
  return `${Object.entries(values)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")}\n`;
}

describe("parseGuardrails", () => {
  it("reads the committed config/guardrails.yaml", () => {
    expect(parseGuardrails(readFileSync("config/guardrails.yaml", "utf8"))).toEqual({
      maxWritesPerJob: 50,
      maxWritesPerHourPerWorkspace: 500,
      testMaxIssuesPerRun: 5,
      internalLabel: "internal",
      internalCommentPrefix: "[internal]",
    });
  });

  it("keeps the limits equal to guardrails.md", () => {
    const doc = readFileSync(".kiro/steering/guardrails.md", "utf8");
    expect(doc).toContain(`(default ${GUARDRAIL_LIMITS.maxWritesPerJob})`);
    expect(doc).toContain(`(default ${GUARDRAIL_LIMITS.maxWritesPerHourPerWorkspace})`);
    expect(doc).toContain(`at most ${GUARDRAIL_LIMITS.testMaxIssuesPerRun} issues per test run`);
    expect(doc).toContain(`the label \`${GUARDRAIL_LIMITS.internalLabel}\``);
    expect(doc).toContain(`starting with \`${GUARDRAIL_LIMITS.internalCommentPrefix}\``);
  });

  it("accepts tighter values", () => {
    const tight = parseGuardrails(
      yamlOf({
        ...BASE,
        max_writes_per_job: 10,
        max_writes_per_hour_per_workspace: 100,
        test_max_issues_per_run: 2,
      }),
    );
    expect(tight.maxWritesPerJob).toBe(10);
    expect(tight.maxWritesPerHourPerWorkspace).toBe(100);
    expect(tight.testMaxIssuesPerRun).toBe(2);
  });

  const looser: Array<[string, Record<string, string | number>, RegExp]> = [
    ["more writes per job", { ...BASE, max_writes_per_job: 51 }, /max_writes_per_job/],
    [
      "more writes per hour",
      { ...BASE, max_writes_per_hour_per_workspace: 501 },
      /max_writes_per_hour_per_workspace/,
    ],
    ["more test issues", { ...BASE, test_max_issues_per_run: 6 }, /test_max_issues_per_run/],
    ["a zero cap", { ...BASE, max_writes_per_job: 0 }, /max_writes_per_job/],
    ["a negative cap", { ...BASE, test_max_issues_per_run: -1 }, /test_max_issues_per_run/],
    ["a fraction", { ...BASE, max_writes_per_job: 2.5 }, /max_writes_per_job/],
    ["another internal label", { ...BASE, internal_label: "private" }, /internal_label/],
    [
      "another comment prefix",
      { ...BASE, internal_comment_prefix: '"[private]"' },
      /internal_comment_prefix/,
    ],
    ["an unknown field", { ...BASE, max_deletes: 1 }, /max_deletes/],
  ];

  for (const [what, values, message] of looser) {
    it(`rejects ${what} with ConfigError`, () => {
      const text = yamlOf(values);
      expect(() => parseGuardrails(text)).toThrow(ConfigError);
      expect(() => parseGuardrails(text)).toThrow(message);
    });
  }

  it("rejects a missing field", () => {
    const { test_max_issues_per_run: _dropped, ...rest } = BASE;
    expect(() => parseGuardrails(yamlOf(rest))).toThrow(/test_max_issues_per_run/);
  });

  it("names the file on invalid YAML", () => {
    expect(() => parseGuardrails("max_writes_per_job: [")).toThrow(/config\/guardrails\.yaml/);
  });
});
