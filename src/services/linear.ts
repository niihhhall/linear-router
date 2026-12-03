/**
 * Linear service: one GraphQL client per workspace that acts as the OAuth app `Workspace Router`.
 *
 * Each workspace gets an app actor token with the client credentials grant (MARKEYE-197), using
 * only that workspace's app id and secret from the registry (R2). The token is kept, renewed when
 * less than a day is left, and renewed once after a 401. Rate limits follow Linear's headers
 * (tech rule 9). Errors name the workspace slug, the step and the Linear error type; they never
 * hold the client id, the secret, a token or text from Linear.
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
import { AuthError, LinearError, RateLimitError, RouterError } from "../domain/errors.js";
import type { Registry } from "../domain/registry.js";

export interface LinearServiceOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  policy?: RetryPolicy;
}

const LINEAR_API_URL = "https://api.linear.app/graphql";
const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
/** One scope set everywhere: a token with other scopes revokes the app's tokens in that workspace. */
const APP_SCOPE = "read,write";
/** Renew the token when less than this is left. Tokens last 30 days. */
const TOKEN_RENEW_BEFORE_MS = 86_400_000;

const VIEWER_QUERY =
  "query RouterViewer { viewer { id name app } organization { id name urlKey } }";

const ViewerData = z.object({
  viewer: z.object({ id: z.string().min(1), name: z.string(), app: z.boolean().nullish() }),
  organization: z.object({ id: z.string().min(1), name: z.string(), urlKey: z.string() }),
});

const TokenReply = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

const TokenErrorReply = z.object({ error_description: z.string() }).partial();

const RETRYABLE_TYPES = new Set<LinearErrorType>([
  LinearErrorType.NetworkError,
  LinearErrorType.InternalError,
  LinearErrorType.LockTimeout,
  LinearErrorType.Unknown,
]);

/** Router errors that are safe to try again. Kept outside the error so messages stay plain. */
const RETRYABLE = new WeakSet<Error>();

function retryable<T extends Error>(err: T): T {
  RETRYABLE.add(err);
  return err;
}

interface Mapped {
  error: RouterError;
  retryable: boolean;
  rateLimited: boolean;
  /** Linear said the token is not valid: renew it once and try again. */
  tokenRejected: boolean;
}

function mapError(err: unknown, slug: string, step: string, hint: RateLimitHint): Mapped {
  const where = `workspace "${slug}" during ${step}`;
  if (err instanceof RouterError) {
    return {
      error: err,
      retryable: RETRYABLE.has(err),
      rateLimited: err instanceof RateLimitError,
      tokenRejected: false,
    };
  }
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
        tokenRejected: false,
      };
    }
    if (type === LinearErrorType.AuthenticationError || type === LinearErrorType.Forbidden) {
      return {
        error: new AuthError(`Linear rejected the app token for ${where} (${type}${status})`),
        retryable: false,
        rateLimited: false,
        tokenRejected: type === LinearErrorType.AuthenticationError,
      };
    }
    return {
      error: new LinearError(`Linear failed for ${where} (${type}${status})`),
      retryable: RETRYABLE_TYPES.has(type),
      rateLimited: false,
      tokenRejected: false,
    };
  }
  // Not an SDK error: fetch could not reach Linear (network down, DNS, reset). Safe to retry.
  const kind = err instanceof Error ? err.name : "unknown";
  return {
    error: new LinearError(`Linear could not be reached for ${where} (${kind})`),
    retryable: true,
    rateLimited: false,
    tokenRejected: false,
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
    // ConfigError when the workspace is unknown or its app id or secret is missing (R2).
    const credentials = registry.appCredentials(slug);
    const { clientIdEnv, clientSecretEnv } = registry.get(slug);
    let hint: RateLimitHint = {};
    let token: { value: string; expiresAtMs: number } | undefined;
    let pendingToken: Promise<string> | undefined;

    async function requestToken(): Promise<string> {
      const where = `workspace "${slug}" during token`;
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        scope: APP_SCOPE,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      });
      let response: Response;
      try {
        response = await baseFetch(LINEAR_TOKEN_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body,
        });
      } catch (err) {
        const kind = err instanceof Error ? err.name : "unknown";
        throw retryable(new LinearError(`Linear could not be reached for ${where} (${kind})`));
      }
      const reply: unknown = await response.json().catch(() => undefined);
      if (response.status === 429) {
        hint = readRateLimitHeaders((name) => response.headers.get(name));
        throw retryable(new RateLimitError(`Linear rate limit for ${where}`));
      }
      if (response.status >= 500) {
        throw retryable(new LinearError(`Linear failed for ${where} (HTTP ${response.status})`));
      }
      if (!response.ok) {
        const description = TokenErrorReply.safeParse(reply).data?.error_description ?? "";
        if (description.includes("client_credentials")) {
          throw new AuthError(
            `Client credentials is off for the Workspace Router app in ${where}; turn it on in Linear (Settings, API, OAuth applications)`,
          );
        }
        throw new AuthError(
          `Linear rejected the app credentials for ${where} (HTTP ${response.status}); check ${clientIdEnv} and ${clientSecretEnv}`,
        );
      }
      const parsed = TokenReply.safeParse(reply);
      if (!parsed.success) {
        throw new LinearError(`Linear sent an unexpected token reply for ${where}`);
      }
      token = {
        value: parsed.data.access_token,
        expiresAtMs: now() + parsed.data.expires_in * 1000,
      };
      return token.value;
    }

    function currentToken(): Promise<string> {
      if (token && token.expiresAtMs - now() > TOKEN_RENEW_BEFORE_MS) {
        return Promise.resolve(token.value);
      }
      // Parallel calls share one token request.
      pendingToken ??= requestToken().finally(() => {
        pendingToken = undefined;
      });
      return pendingToken;
    }

    const trackedFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const response = await baseFetch(url, init);
      hint = readRateLimitHeaders((name) => response.headers.get(name));
      return response;
    };
    // The token goes in each request's header; the client itself holds no secret.
    const client = new LinearGraphQLClient(LINEAR_API_URL, {
      headers: { "User-Agent": "linear-router" },
      fetch: trackedFetch,
    });

    async function graphql(query: string): Promise<unknown> {
      const accessToken = await currentToken();
      const response = await client.rawRequest(query, undefined, {
        Authorization: `Bearer ${accessToken}`,
      });
      return response.data;
    }

    async function run<T>(step: string, op: () => Promise<T>): Promise<T> {
      let renewed = false;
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
          if (mapped.tokenRejected && !renewed && attempt < policy.maxAttempts) {
            // The token may be revoked before it expires: get a new one once, then try again.
            renewed = true;
            token = undefined;
            continue;
          }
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
          const parsed = ViewerData.safeParse(await graphql(VIEWER_QUERY));
          if (!parsed.success) {
            throw new LinearError(`Linear sent an unexpected viewer reply for workspace "${slug}"`);
          }
          const { viewer, organization } = parsed.data;
          return {
            userId: viewer.id,
            userName: viewer.name,
            isApp: viewer.app === true,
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
