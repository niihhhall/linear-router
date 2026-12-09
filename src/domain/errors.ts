/**
 * Error classes for the router. Every failure has one class and one fix line (tech rule 11).
 *
 * The fix lines are copied into alerts and must match `docs/troubleshooting.md` row for row.
 */

export const FIX_LINES = {
  ConfigError: "Add the env var on Render and the entry in `config/workspaces.yaml`",
  AuthError:
    "Check the Workspace Router app id and secret in that workspace, client credentials on, then update the env vars",
  SignatureError: "Check the webhook secret env var matches the one in Linear",
  RateLimitError: "Wait; the worker retries with back off",
  MappingError: "Add the missing state or label in the client team, then `resync`",
  GuardrailError: "Read the log line; raise the cap only with operator yes",
  LinearError: "Read the log line and retry with `resync`",
  NotionError:
    "Check `NOTION_TOKEN` and that the dashboard parent page is shared with the integration, then `resync`",
} as const;

export type ErrorCode = keyof typeof FIX_LINES;

export const ERROR_CLASSES = Object.keys(FIX_LINES) as readonly ErrorCode[];

/** Base class. Messages must hold ids only, never issue text, comment text or keys (tech rule 8). */
export abstract class RouterError extends Error {
  abstract readonly code: ErrorCode;

  get fixLine(): string {
    return FIX_LINES[this.code];
  }
}

function defineError(code: ErrorCode) {
  return class extends RouterError {
    readonly code = code;
    override readonly name = code;
  };
}

/** A workspace, key or webhook secret is missing or unknown. The router fails closed. */
export class ConfigError extends defineError("ConfigError") {}
/** Linear rejected the API key of a workspace. */
export class AuthError extends defineError("AuthError") {}
/** A webhook failed the signature or timestamp check. */
export class SignatureError extends defineError("SignatureError") {}
/** Linear rate limit was hit. */
export class RateLimitError extends defineError("RateLimitError") {}
/** No matching state, team, label or field on the other side. */
export class MappingError extends defineError("MappingError") {}
/** A cap, the privacy rule or test mode stopped a write. */
export class GuardrailError extends defineError("GuardrailError") {}
/** Any other Linear API error. */
export class LinearError extends defineError("LinearError") {}
/** A Notion API error while writing a client dashboard. */
export class NotionError extends defineError("NotionError") {}
