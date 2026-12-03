import { describe, expect, it } from "vitest";
import { GuardrailError } from "../../src/domain/errors.js";
import { assertNoDashes, cleanDashes } from "../../src/domain/text.js";

const EN = "\u2013";
const EM = "\u2014";

describe("cleanDashes", () => {
  it("turns an en dash between numbers into a hyphen", () => {
    expect(cleanDashes(`pages 5${EN}10`)).toBe("pages 5-10");
  });

  it("turns a spaced dash into a comma", () => {
    expect(cleanDashes(`synced ${EM} all good`)).toBe("synced, all good");
    expect(cleanDashes(`synced ${EN} all good`)).toBe("synced, all good");
  });

  it("turns an unspaced em dash into a comma and a space", () => {
    expect(cleanDashes(`synced${EM}all good`)).toBe("synced, all good");
  });

  it("turns an unspaced en dash between words into a hyphen", () => {
    expect(cleanDashes(`hub${EN}client`)).toBe("hub-client");
  });

  it("keeps text without dashes unchanged", () => {
    const text = "From Nihal: plain-hyphen text, with commas.";
    expect(cleanDashes(text)).toBe(text);
  });

  it("leaves no en or em dash in any output", () => {
    const messy = `${EM}start ${EN} middle ${EM}${EM} end${EN}`;
    expect(cleanDashes(messy)).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("assertNoDashes", () => {
  it("accepts clean text", () => {
    expect(() => assertNoDashes("clean text")).not.toThrow();
  });

  it("throws GuardrailError on an en dash or an em dash", () => {
    expect(() => assertNoDashes(`a ${EN} b`)).toThrow(GuardrailError);
    expect(() => assertNoDashes(`a ${EM} b`)).toThrow(GuardrailError);
  });
});
