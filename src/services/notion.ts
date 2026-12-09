/**
 * Notion service: writes client dashboards with an internal integration token (`NOTION_TOKEN`).
 *
 * API version 2025-09-03 (databases hold data sources; the views API is available). Requests are
 * spaced to stay under Notion's average of about 3 per second, and a 429 waits for `Retry-After`
 * (tech rule 9). Reads are retried after a network or server error; writes only after a 429,
 * because a write may have run (same rule as Linear). Errors hold ids and status codes only.
 */

import type {
  NotionBlock,
  NotionDatabase,
  NotionPageInfo,
  NotionPort,
} from "../adapters/notion-port.js";
import { ConfigError, NotionError, RateLimitError } from "../domain/errors.js";

export const NOTION_VERSION = "2025-09-03";
const API = "https://api.notion.com/v1";
/** Spacing between requests: about 3 per second. */
const MIN_GAP_MS = 340;
const MAX_TRIES = 4;
/** Longest Retry-After the router waits inside one job; longer: the job retries later. */
const MAX_WAIT_MS = 60_000;

export interface NotionServiceOptions {
  token: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** The page id inside a Notion page link or a bare id, in dashed form. */
export function notionPageId(urlOrId: string): string {
  const compact = urlOrId.trim().split(/[?#]/)[0]?.replace(/-/g, "") ?? "";
  const m = /([0-9a-f]{32})$/i.exec(compact);
  if (!m?.[1]) throw new ConfigError("NOTION_PARENT_PAGE_URL holds no Notion page id");
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createNotionPort(options: NotionServiceOptions): NotionPort {
  const token = options.token.trim();
  if (token === "") throw new ConfigError("NOTION_TOKEN is empty");
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => Date.now());
  let last = 0;

  async function request(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    step: string,
    body?: unknown,
    allow404 = false,
  ): Promise<unknown> {
    const write = method !== "GET";
    for (let attempt = 1; ; attempt++) {
      const gap = last + MIN_GAP_MS - now();
      if (gap > 0) await sleep(gap);
      last = now();
      let res: Response;
      try {
        res = await doFetch(`${API}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "notion-version": NOTION_VERSION,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        if (!write && attempt < MAX_TRIES) {
          await sleep(500 * attempt);
          continue;
        }
        throw new NotionError(`Notion did not answer during ${step}`);
      }
      if (res.ok) return res.json();
      if (res.status === 404 && allow404) return null;
      if (res.status === 429) {
        const wait = Number(res.headers.get("retry-after") ?? "1") * 1000;
        if (attempt < MAX_TRIES && wait <= MAX_WAIT_MS) {
          await sleep(Number.isFinite(wait) && wait > 0 ? wait : 1000);
          continue;
        }
        throw new RateLimitError(`Notion rate limit during ${step}`);
      }
      if (res.status >= 500 && !write && attempt < MAX_TRIES) {
        await sleep(500 * attempt);
        continue;
      }
      let code = "";
      try {
        code = String(((await res.json()) as { code?: unknown }).code ?? "");
      } catch {
        code = "";
      }
      throw new NotionError(`Notion answered ${res.status} ${code} during ${step}`.trim());
    }
  }

  const obj = (v: unknown) => (v ?? {}) as Record<string, unknown>;
  const look = (l: { icon?: string | undefined; coverUrl?: string | undefined }) => ({
    ...(l.icon ? { icon: { type: "emoji", emoji: l.icon } } : {}),
    ...(l.coverUrl ? { cover: { type: "external", external: { url: l.coverUrl } } } : {}),
  });
  const propertyIdsOf = async (dataSourceId: string) => {
    const ds = obj(await request("GET", `/data_sources/${dataSourceId}`, "notion.data_source.get"));
    const ids: Record<string, string> = {};
    for (const [name, value] of Object.entries(obj(ds.properties))) {
      ids[name] = String(obj(value).id ?? "");
    }
    return ids;
  };
  const pageInfo = (p: Record<string, unknown>): NotionPageInfo => ({
    id: String(p.id),
    url: String(p.url ?? ""),
    gone: p.archived === true || p.in_trash === true,
  });

  const port: NotionPort = {
    getPage: async (pageId) => {
      const p = await request("GET", `/pages/${pageId}`, "notion.page.get", undefined, true);
      return p ? pageInfo(obj(p)) : null;
    },

    createPage: async (input) => {
      const parent =
        "pageId" in input.parent
          ? { type: "page_id", page_id: input.parent.pageId }
          : { type: "data_source_id", data_source_id: input.parent.dataSourceId };
      const children = input.children ?? [];
      const p = obj(
        await request("POST", "/pages", "notion.page.create", {
          parent,
          properties: input.properties,
          ...look({ icon: input.icon, coverUrl: input.coverUrl }),
          children: children.slice(0, 100),
        }),
      );
      const info = pageInfo(p);
      if (children.length > 100) await port.appendChildren(info.id, children.slice(100));
      return { id: info.id, url: info.url };
    },

    updatePage: async (pageId, properties) => {
      await request("PATCH", `/pages/${pageId}`, "notion.page.update", { properties });
    },

    setPageLook: async (pageId, l) => {
      await request("PATCH", `/pages/${pageId}`, "notion.page.look", look(l));
    },

    getPropertyIds: (dataSourceId) => propertyIdsOf(dataSourceId),

    createDatabase: async (input) => {
      const db = obj(
        await request("POST", "/databases", "notion.database.create", {
          parent: { type: "page_id", page_id: input.parentPageId },
          title: [{ type: "text", text: { content: input.title } }],
          is_inline: true,
          initial_data_source: { properties: input.properties },
        }),
      );
      const sources = (db.data_sources ?? []) as { id?: string }[];
      const dataSourceId = sources[0]?.id;
      if (!dataSourceId) throw new NotionError("Notion created a database with no data source");
      const propertyIds = await propertyIdsOf(dataSourceId);
      return { databaseId: String(db.id), dataSourceId, propertyIds } satisfies NotionDatabase;
    },

    createView: async (input) => {
      const t = input.target;
      const where =
        "databaseId" in t
          ? { database_id: t.databaseId, position: { type: t.first ? "start" : "end" } }
          : "dashboardViewId" in t
            ? { view_id: t.dashboardViewId }
            : {
                create_database: {
                  parent: { type: "page_id", page_id: t.pageId },
                  ...(t.afterBlockId
                    ? { position: { type: "after_block", block_id: t.afterBlockId } }
                    : {}),
                  show_data_source_title: false,
                },
              };
      const v = obj(
        await request("POST", "/views", "notion.view.create", {
          ...where,
          data_source_id: input.dataSourceId,
          name: input.name,
          type: input.type,
          ...(input.configuration ? { configuration: input.configuration } : {}),
          ...(input.filter ? { filter: input.filter } : {}),
        }),
      );
      const parent = obj(v.parent);
      return {
        id: String(v.id),
        databaseId: "pageId" in t && parent.database_id ? String(parent.database_id) : null,
      };
    },

    listChildren: async (blockId) => {
      const out: { id: string; type: string; byBot: boolean }[] = [];
      let cursor: string | null = null;
      do {
        const q: string = cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : "";
        const r = obj(
          await request(
            "GET",
            `/blocks/${blockId}/children?page_size=100${q}`,
            "notion.block.children",
          ),
        );
        for (const b of (r.results ?? []) as Record<string, unknown>[]) {
          out.push({
            id: String(b.id),
            type: String(b.type),
            byBot: obj(b.created_by).type === "bot",
          });
        }
        cursor = r.has_more === true ? String(r.next_cursor ?? "") || null : null;
      } while (cursor);
      return out;
    },

    appendChildren: async (blockId, blocks, after) => {
      let anchor = after;
      for (let i = 0; i < blocks.length; i += 100) {
        const batch: NotionBlock[] = blocks.slice(i, i + 100);
        const r = obj(
          await request("PATCH", `/blocks/${blockId}/children`, "notion.block.append", {
            children: batch,
            ...(anchor ? { after: anchor } : {}),
          }),
        );
        const results = (r.results ?? []) as { id?: string }[];
        // Later batches go after the last block written, so the order is kept.
        if (anchor) anchor = results.at(-1)?.id ?? anchor;
      }
    },

    trashBlock: async (blockId) => {
      await request("DELETE", `/blocks/${blockId}`, "notion.block.trash");
    },
  };
  return port;
}
