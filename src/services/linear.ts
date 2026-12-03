/**
 * Linear service: one `@linear/sdk` client per workspace, with rate limit back off (R2, tech rule 9).
 *
 * Each client gets only its own workspace's key from the registry. Errors name the workspace slug,
 * the step and the Linear error type; they never hold the key or text from Linear.
 */

import { LinearErrorType, LinearGraphQLClient, LinearError as SdkLinearError } from "@linear/sdk";
import { z } from "zod";
import type { LinearPort, LinearPorts, LinearViewer } from "../adapters/linear-port.js";
import {
  DEFAULT_RETRY_POLICY,
  preRequestDelayMs,
  type RateLimitHint,
  type RetryPolicy,
  readRateLimitHeaders,
  retryDelayMs,
} from "../domain/backoff.js";
import { AuthError, LinearError, RateLimitError, type RouterError } from "../domain/errors.js";
import type { Registry } from "../domain/registry.js";

export interface LinearServiceOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  policy?: RetryPolicy;
}

const LINEAR_API_URL = "https://api.linear.app/graphql";

const VIEWER_QUERY = "query RouterViewer { viewer { id name } organization { id name urlKey } }";

const ViewerData = z.object({
  viewer: z.object({ id: z.string().min(1), name: z.string() }),
  organization: z.object({ id: z.string().min(1), name: z.string(), urlKey: z.string() }),
});

const RETRYABLE_TYPES = new Set<LinearErrorType>([
  LinearErrorType.NetworkError,
  LinearErrorType.InternalError,
  LinearErrorType.LockTimeout,
  LinearErrorType.Unknown,
]);

interface Mapped {
  error: RouterError;
  retryable: boolean;
  rateLimited: boolean;
}

function mapError(err: unknown, slug: string, step: string, hint: RateLimitHint): Mapped {
  const where = `workspace "${slug}" during ${step}`;
  if (err instanceof RateLimitError) return { error: err, retryable: false, rateLimited: true };
  if (err instanceof SdkLinearError) {
    const type = err.type ?? LinearErrorType.Unknown;
    const status = err.status === undefined ? "" : `, HTTP ${err.status}`;
    if (type === LinearErrorType.Ratelimited) {
      const wait =
        hint.retryAfterSeconds === undefined
          ? ""
          : `; Linear asks to wait ${hint.retryAfterSeconds} s`;
      return {
        error: new RateLimitError(`Linear rate limit for ${where}${wait}`),
        retryable: true,
        rateLimited: true,
      };
    }
    if (type === LinearErrorType.AuthenticationError || type === LinearErrorType.Forbidden) {
      return {
        error: new AuthError(`Linear rejected the key for ${where} (${type}${status})`),
        retryable: false,
        rateLimited: false,
      };
    }
    return {
      error: new LinearError(`Linear failed for ${where} (${type}${status})`),
      retryable: RETRYABLE_TYPES.has(type),
      rateLimited: false,
    };
  }
  // Not an SDK error: fetch could not reach Linear (network down, DNS, reset). Safe to retry.
  const kind = err instanceof Error ? err.name : "unknown";
  return {
    error: new LinearError(`Linear could not be reached for ${where} (${kind})`),
    retryable: true,
    rateLimited: false,
  };
}

/** Builds Linear ports for every workspace in the registry. Ports are made on first use and kept. */
export function createLinearPorts(
  registry: Registry,
  options: LinearServiceOptions = {},
): LinearPorts {
  const baseFetch = options.fetch ?? globalThis.fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  const ports = new Map<string, LinearPort>();

  function build(slug: string): LinearPort {
    const apiKey = registry.apiKey(slug); // ConfigError when unknown or missing (R2)
    let hint: RateLimitHint = {};

    const trackedFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const response = await baseFetch(url, init);
      hint = readRateLimitHeaders((name) => response.headers.get(name));
      return response;
    };
    // LinearClient applies the key through its own fetch, so a custom fetch would drop the key.
    // The GraphQL client takes a custom fetch; the key goes in the header the same way the SDK
    // sends a personal API key (raw key, no "Bearer").
    const client = new LinearGraphQLClient(LINEAR_API_URL, {
      headers: { Authorization: apiKey, "User-Agent": "linear-router" },
      fetch: trackedFetch,
    });

    async function run<T>(step: string, op: () => Promise<T>): Promise<T> {
      for (let attempt = 1; ; attempt++) {
        const before = preRequestDelayMs(hint, now(), policy);
        if (before === null) {
          throw new RateLimitError(
            `Linear rate limit for workspace "${slug}" during ${step}; window resets later`,
          );
        }
        if (before > 0) await sleep(before);
        try {
          return await op();
        } catch (err) {
          const mapped = mapError(err, slug, step, hint);
          if (!mapped.retryable || attempt >= policy.maxAttempts) throw mapped.error;
          const wait = retryDelayMs(attempt, mapped.rateLimited ? hint : {}, now(), policy, random);
          if (wait === null) throw mapped.error;
          await sleep(wait);
        }
      }
    }

    return {
      viewer: () =>
        run("viewer", async (): Promise<LinearViewer> => {
          const response = await client.rawRequest(VIEWER_QUERY);
          const parsed = ViewerData.safeParse(response.data);
          if (!parsed.success) {
            throw new LinearError(`Linear sent an unexpected viewer reply for workspace "${slug}"`);
          }
          const { viewer, organization } = parsed.data;
          return {
            userId: viewer.id,
            userName: viewer.name,
            organizationId: organization.id,
            organizationName: organization.name,
            urlKey: organization.urlKey,
          };
        }),
    };
  }

  return {
    forWorkspace(slug) {
      const existing = ports.get(slug);
      if (existing) return existing;
      const port = build(slug);
      ports.set(slug, port);
      return port;
    },
  };
}
