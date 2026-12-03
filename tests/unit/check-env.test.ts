import { describe, expect, it } from "vitest";
import { checkEnv, parseEnvExample, workspaceEnvNames } from "../../scripts/check-env.js";
import { STATIC_ENV_NAMES } from "../../src/domain/env-names.js";

const WORKSPACES = `
workspaces:
  - slug: markeye
    role: hub
    client_id_env: LINEAR_CLIENT_ID_MARKEYE
    client_secret_env: LINEAR_CLIENT_SECRET_MARKEYE
    webhook_secret_env: LINEAR_WEBHOOK_SECRET_MARKEYE
    test: false
`;

const staticLines = STATIC_ENV_NAMES.map((name) => `${name}=`).join("\n");
const GOOD_EXAMPLE = `# comment\n${staticLines}\nLINEAR_CLIENT_ID_MARKEYE=\nLINEAR_CLIENT_SECRET_MARKEYE=\nLINEAR_WEBHOOK_SECRET_MARKEYE=\n`;

describe("parseEnvExample", () => {
  it("reads names and values and skips comments and blank lines", () => {
    expect(parseEnvExample("# note\n\nA=\nB=x\n")).toEqual([
      { name: "A", value: "", line: 3 },
      { name: "B", value: "x", line: 4 },
    ]);
  });
});

describe("workspaceEnvNames", () => {
  it("collects the app and webhook env names of every workspace", () => {
    expect(workspaceEnvNames(WORKSPACES)).toEqual([
      "LINEAR_CLIENT_ID_MARKEYE",
      "LINEAR_CLIENT_SECRET_MARKEYE",
      "LINEAR_WEBHOOK_SECRET_MARKEYE",
    ]);
  });
});

describe("checkEnv", () => {
  it("passes when names match and values are empty", () => {
    expect(checkEnv(GOOD_EXAMPLE, WORKSPACES)).toEqual([]);
  });

  it("fails when .env.example holds a value", () => {
    const problems = checkEnv(
      GOOD_EXAMPLE.replace("LINEAR_CLIENT_ID_MARKEYE=", "LINEAR_CLIENT_ID_MARKEYE=abc"),
      WORKSPACES,
    );
    expect(problems.join("\n")).toMatch(/LINEAR_CLIENT_ID_MARKEYE has a value/);
  });

  it("fails on a name nobody uses", () => {
    expect(checkEnv(`${GOOD_EXAMPLE}UNUSED_NAME=\n`, WORKSPACES).join("\n")).toMatch(
      /UNUSED_NAME is not used/,
    );
  });

  it("fails when a workspace env name is missing from .env.example", () => {
    const missing = GOOD_EXAMPLE.replace("LINEAR_WEBHOOK_SECRET_MARKEYE=\n", "");
    expect(checkEnv(missing, WORKSPACES).join("\n")).toMatch(
      /LINEAR_WEBHOOK_SECRET_MARKEYE is missing/,
    );
  });

  it("fails on a duplicate name", () => {
    expect(checkEnv(`${GOOD_EXAMPLE}DATABASE_URL=\n`, WORKSPACES).join("\n")).toMatch(
      /DATABASE_URL is listed twice/,
    );
  });

  it("matches the committed .env.example and config/workspaces.yaml", async () => {
    const { readFileSync } = await import("node:fs");
    const problems = checkEnv(
      readFileSync(".env.example", "utf8"),
      readFileSync("config/workspaces.yaml", "utf8"),
    );
    expect(problems).toEqual([]);
  });
});
