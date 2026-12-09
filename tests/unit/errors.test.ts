import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AuthError,
  ConfigError,
  ERROR_CLASSES,
  FIX_LINES,
  GuardrailError,
  LinearError,
  MappingError,
  NotionError,
  RateLimitError,
  RouterError,
  SignatureError,
} from "../../src/domain/errors.js";

describe("error classes", () => {
  it("has exactly the classes named in tech rule 11", () => {
    expect([...ERROR_CLASSES].sort()).toEqual(
      [
        "AuthError",
        "ConfigError",
        "GuardrailError",
        "LinearError",
        "MappingError",
        "NotionError",
        "RateLimitError",
        "SignatureError",
      ].sort(),
    );
  });

  it("gives every class a code and a non-empty fix line", () => {
    const made = [
      new AuthError("x"),
      new ConfigError("x"),
      new GuardrailError("x"),
      new LinearError("x"),
      new MappingError("x"),
      new RateLimitError("x"),
      new SignatureError("x"),
      new NotionError("x"),
    ];
    for (const err of made) {
      expect(err).toBeInstanceOf(RouterError);
      expect(err).toBeInstanceOf(Error);
      expect(err.name).toBe(err.code);
      expect(err.fixLine).toBe(FIX_LINES[err.code]);
      expect(err.fixLine.length).toBeGreaterThan(10);
    }
  });

  it("keeps the cause when one is given", () => {
    const cause = new Error("inner");
    expect(new LinearError("outer", { cause }).cause).toBe(cause);
  });

  it("matches docs/troubleshooting.md row for row", () => {
    const doc = readFileSync("docs/troubleshooting.md", "utf8");
    for (const code of ERROR_CLASSES) {
      const row = doc.split("\n").find((line) => line.startsWith(`| ${code} |`));
      expect(row, `row for ${code}`).toBeDefined();
      expect(row?.trim().endsWith(`| ${FIX_LINES[code]} |`), `fix line for ${code}`).toBe(true);
    }
  });
});
