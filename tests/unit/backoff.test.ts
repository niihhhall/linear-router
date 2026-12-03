import { describe, expect, it } from "vitest";
import {
  DEFAULT_RETRY_POLICY,
  preRequestDelayMs,
  readRateLimitHeaders,
  retryDelayMs,
} from "../../src/domain/backoff.js";

const policy = { maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 60_000 };
const NOW = 1_800_000_000_000;
const noJitter = () => 0;
const fullJitter = () => 0.999;

function headers(values: Record<string, string>): (name: string) => string | null {
  const lower = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  return (name) => lower[name.toLowerCase()] ?? null;
}

describe("readRateLimitHeaders", () => {
  it("reads the request window", () => {
    expect(
      readRateLimitHeaders(
        headers({
          "X-RateLimit-Requests-Remaining": "12",
          "X-RateLimit-Requests-Reset": String(NOW + 5000),
        }),
      ),
    ).toEqual({ remaining: 12, resetAtMs: NOW + 5000 });
  });

  it("reads Retry-After seconds", () => {
    expect(readRateLimitHeaders(headers({ "Retry-After": "7" }))).toEqual({ retryAfterSeconds: 7 });
  });

  it("uses the tightest of request, endpoint and complexity windows", () => {
    const hint = readRateLimitHeaders(
      headers({
        "X-RateLimit-Requests-Remaining": "900",
        "X-RateLimit-Requests-Reset": String(NOW + 1000),
        "X-RateLimit-Endpoint-Requests-Remaining": "0",
        "X-RateLimit-Endpoint-Requests-Reset": String(NOW + 9000),
        "X-RateLimit-Complexity-Remaining": "50000",
        "X-RateLimit-Complexity-Reset": String(NOW + 2000),
      }),
    );
    expect(hint).toEqual({ remaining: 0, resetAtMs: NOW + 9000 });
  });

  it("ignores missing or broken values", () => {
    expect(
      readRateLimitHeaders(
        headers({ "X-RateLimit-Requests-Remaining": "abc", "Retry-After": "-3" }),
      ),
    ).toEqual({});
  });
});

describe("retryDelayMs", () => {
  it("waits for Retry-After plus jitter", () => {
    expect(retryDelayMs(1, { retryAfterSeconds: 2 }, NOW, policy, noJitter)).toBe(2000);
    expect(retryDelayMs(1, { retryAfterSeconds: 2 }, NOW, policy, fullJitter)).toBe(2499);
  });

  it("waits until the reset time when there is no Retry-After", () => {
    expect(retryDelayMs(1, { remaining: 0, resetAtMs: NOW + 4000 }, NOW, policy, noJitter)).toBe(
      4000,
    );
  });

  it("grows the wait when the server gives no hint", () => {
    expect(retryDelayMs(1, {}, NOW, policy, noJitter)).toBe(500);
    expect(retryDelayMs(2, {}, NOW, policy, noJitter)).toBe(1000);
    expect(retryDelayMs(3, {}, NOW, policy, noJitter)).toBe(2000);
  });

  it("never waits longer than the cap when guessing", () => {
    expect(retryDelayMs(30, {}, NOW, policy, fullJitter)).toBe(policy.maxDelayMs);
  });

  it("gives up (null) when the server asks for a wait longer than the cap", () => {
    expect(retryDelayMs(1, { retryAfterSeconds: 3600 }, NOW, policy, noJitter)).toBeNull();
    expect(
      retryDelayMs(1, { resetAtMs: NOW + 3_600_000, remaining: 0 }, NOW, policy, noJitter),
    ).toBeNull();
  });

  it("has a default policy of 3 tries and a 60 second cap", () => {
    expect(DEFAULT_RETRY_POLICY).toEqual({ maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 60_000 });
  });
});

describe("preRequestDelayMs", () => {
  it("does not wait while requests remain", () => {
    expect(preRequestDelayMs({ remaining: 3, resetAtMs: NOW + 5000 }, NOW, policy)).toBe(0);
    expect(preRequestDelayMs({}, NOW, policy)).toBe(0);
  });

  it("waits until the reset when nothing remains", () => {
    expect(preRequestDelayMs({ remaining: 0, resetAtMs: NOW + 5000 }, NOW, policy)).toBe(5000);
  });

  it("does not wait when the reset time has passed", () => {
    expect(preRequestDelayMs({ remaining: 0, resetAtMs: NOW - 1 }, NOW, policy)).toBe(0);
  });

  it("gives up (null) when the reset is further away than the cap", () => {
    expect(preRequestDelayMs({ remaining: 0, resetAtMs: NOW + 3_600_000 }, NOW, policy)).toBeNull();
  });
});
