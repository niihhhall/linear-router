/**
 * Wait times for Linear rate limits and retries (tech rule 9). Pure: no clock, no sleep, no network.
 *
 * Limits are read from Linear's response headers, never hardcoded.
 */

export interface RetryPolicy {
  /** Total tries, the first one included. */
  maxAttempts: number;
  /** First guessed wait, and the jitter range. */
  baseDelayMs: number;
  /** Longest wait the router accepts; a longer server wait gives up so the job can run later. */
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 60_000,
};

/** What Linear said about the rate limit in its last response. */
export interface RateLimitHint {
  remaining?: number;
  resetAtMs?: number;
  retryAfterSeconds?: number;
}

type HeaderGetter = (name: string) => string | null;

const WINDOWS = [
  ["X-RateLimit-Requests-Remaining", "X-RateLimit-Requests-Reset"],
  ["X-RateLimit-Endpoint-Requests-Remaining", "X-RateLimit-Endpoint-Requests-Reset"],
  ["X-RateLimit-Complexity-Remaining", "X-RateLimit-Complexity-Reset"],
] as const;

function wholeNumber(raw: string | null): number | undefined {
  if (raw === null || !/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) ? value : undefined;
}

/** Reads the rate limit headers. Uses the tightest window of requests, endpoint and complexity. */
export function readRateLimitHeaders(get: HeaderGetter): RateLimitHint {
  const hint: RateLimitHint = {};
  const retryAfter = wholeNumber(get("Retry-After"));
  if (retryAfter !== undefined) hint.retryAfterSeconds = retryAfter;

  let tightest: { remaining: number; resetAtMs?: number } | undefined;
  for (const [remainingName, resetName] of WINDOWS) {
    const remaining = wholeNumber(get(remainingName));
    if (remaining === undefined) continue;
    const resetAtMs = wholeNumber(get(resetName));
    const later = (resetAtMs ?? 0) > (tightest?.resetAtMs ?? 0);
    if (
      !tightest ||
      remaining < tightest.remaining ||
      (remaining === tightest.remaining && later)
    ) {
      tightest = resetAtMs === undefined ? { remaining } : { remaining, resetAtMs };
    }
  }
  if (tightest) {
    hint.remaining = tightest.remaining;
    if (tightest.resetAtMs !== undefined) hint.resetAtMs = tightest.resetAtMs;
  }
  return hint;
}

function serverWaitMs(hint: RateLimitHint, nowMs: number): number | undefined {
  if (hint.retryAfterSeconds !== undefined) return hint.retryAfterSeconds * 1000;
  if (hint.remaining === 0 && hint.resetAtMs !== undefined && hint.resetAtMs > nowMs) {
    return hint.resetAtMs - nowMs;
  }
  return undefined;
}

/**
 * Wait before try number `attempt + 1`. `attempt` counts failed tries, starting at 1.
 * Returns null when the server asks for a wait longer than the cap.
 */
export function retryDelayMs(
  attempt: number,
  hint: RateLimitHint,
  nowMs: number,
  policy: RetryPolicy,
  random: () => number,
): number | null {
  const jitter = Math.floor(random() * policy.baseDelayMs);
  const server = serverWaitMs(hint, nowMs);
  if (server !== undefined) {
    if (server > policy.maxDelayMs) return null;
    return Math.min(server + jitter, policy.maxDelayMs);
  }
  const guess = policy.baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(guess + jitter, policy.maxDelayMs);
}

/** Wait before a new request when the last response said nothing remains. Null: longer than the cap. */
export function preRequestDelayMs(
  hint: RateLimitHint,
  nowMs: number,
  policy: RetryPolicy,
): number | null {
  if (hint.remaining !== 0 || hint.resetAtMs === undefined || hint.resetAtMs <= nowMs) return 0;
  const wait = hint.resetAtMs - nowMs;
  return wait > policy.maxDelayMs ? null : wait;
}
