import { describe, expect, it } from "vitest";
import { findDashes, isProbablyBinary } from "../../scripts/check-dashes.js";

describe("findDashes", () => {
  it("returns the 1-based line numbers that hold an en or em dash", () => {
    const text = ["clean", "bad \u2013 here", "clean", "bad\u2014too"].join("\n");
    expect(findDashes(text)).toEqual([2, 4]);
  });

  it("returns an empty list for clean text", () => {
    expect(findDashes("plain - hyphen\nand, commas")).toEqual([]);
  });

  it("handles Windows line ends", () => {
    expect(findDashes("a\r\nb \u2014 c\r\n")).toEqual([2]);
  });
});

describe("isProbablyBinary", () => {
  it("treats a buffer with a NUL byte as binary", () => {
    expect(isProbablyBinary(Buffer.from([0x50, 0x00, 0x4e]))).toBe(true);
  });

  it("treats normal text as not binary", () => {
    expect(isProbablyBinary(Buffer.from("hello", "utf8"))).toBe(false);
  });
});
