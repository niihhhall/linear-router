/**
 * Env names the router reads that are not tied to one workspace.
 *
 * Per workspace names (API key, webhook secret) live in `config/workspaces.yaml`.
 * `scripts/check-env.ts` checks `.env.example` against both lists.
 */
export const STATIC_ENV_NAMES = [
  "DATABASE_URL",
  "ROUTER_TEST_MODE",
  "MCP_BEARER_TOKEN",
  "ALERT_WEBHOOK_URL",
  // Client dashboards in Notion (Markeye to Notion only). Both empty: Notion sync is off.
  "NOTION_TOKEN",
  "NOTION_PARENT_PAGE_URL",
] as const;

export type StaticEnvName = (typeof STATIC_ENV_NAMES)[number];
