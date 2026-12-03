import { describe, expect, it } from "vitest";
import { buildCodemap, describeModule, type RepoFile } from "../../scripts/codemap.js";

const files: RepoFile[] = [
  {
    path: "src/domain/text.ts",
    content: `/** Cleans dashes. More words here. */\nexport function cleanDashes() {}\nexport const X = 1;\nfunction hidden() {}\n`,
  },
  {
    path: "src/domain/errors.ts",
    content: `/**\n * Error classes with fix lines.\n */\nexport class RouterError extends Error {}\nexport type Code = string;\n`,
  },
  {
    path: "tests/unit/text.test.ts",
    content: `import { cleanDashes } from "../../src/domain/text.js";\n`,
  },
  { path: "config/guardrails.yaml", content: "max_writes_per_job: 50\n" },
  { path: "docs/render.md", content: "# Runbook: Render\n\nBody\n" },
];

describe("describeModule", () => {
  it("takes the first doc sentence and the public names", () => {
    const first = files[0];
    if (!first) throw new Error("fixture missing");
    expect(describeModule(first, files)).toEqual({
      path: "src/domain/text.ts",
      summary: "Cleans dashes.",
      exports: ["X", "cleanDashes"],
      tests: ["tests/unit/text.test.ts"],
    });
  });

  it("ignores import text inside a string in a test file", () => {
    const fake: RepoFile = {
      path: "tests/unit/fake.test.ts",
      content: `const fixture = \`import { x } from "../../src/domain/text.js";\`;\n`,
    };
    const first = files[0];
    if (!first) throw new Error("fixture missing");
    expect(describeModule(first, [...files, fake]).tests).toEqual(["tests/unit/text.test.ts"]);
  });

  it("reads a multi-line doc comment", () => {
    const second = files[1];
    if (!second) throw new Error("fixture missing");
    expect(describeModule(second, files).summary).toBe("Error classes with fix lines.");
  });
});

describe("buildCodemap", () => {
  const scripts = { test: "vitest run", lint: "biome check ." };

  it("is the same for the same input in any order", () => {
    const a = buildCodemap(files, scripts);
    const b = buildCodemap([...files].reverse(), scripts);
    expect(a).toBe(b);
  });

  it("lists modules, tests, commands, config and docs", () => {
    const map = buildCodemap(files, scripts);
    expect(map.startsWith("---\ninclusion: always\n---\n")).toBe(true);
    expect(map).toContain(
      "`src/domain/text.ts`: Cleans dashes. Exports: `X`, `cleanDashes`. Tests: `tests/unit/text.test.ts`",
    );
    expect(map).toContain(
      "`src/domain/errors.ts`: Error classes with fix lines. Exports: `Code`, `RouterError`. Tests: none",
    );
    expect(map).toContain("`pnpm lint`: `biome check .`");
    expect(map).toContain("`config/guardrails.yaml`");
    expect(map).toContain("`docs/render.md`: Runbook: Render");
  });

  it("holds no en or em dash", () => {
    expect(buildCodemap(files, scripts)).not.toMatch(/[\u2013\u2014]/);
  });
});
