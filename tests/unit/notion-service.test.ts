import { describe, expect, it } from "vitest";
import { ConfigError, NotionError } from "../../src/domain/errors.js";
import { createNotionPort, NOTION_VERSION, notionPageId } from "../../src/services/notion.js";

function harness(replies: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const waits: number[] = [];
  const port = createNotionPort({
    token: "secret-token",
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = replies.shift();
      if (!r) throw new Error("test: no reply left");
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch,
    sleep: async (ms) => {
      waits.push(ms);
    },
    now: () => 0,
  });
  return { port, calls, waits };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("Notion service", () => {
  it("reads the page id from a page link", () => {
    expect(
      notionPageId("https://www.notion.so/Client-Dashboard-35e3a1b2c3d4e5f60718293a4b5c6d7e?pvs=4"),
    ).toBe("35e3a1b2-c3d4-e5f6-0718-293a4b5c6d7e");
    expect(() => notionPageId("https://example.com")).toThrow(ConfigError);
  });

  it("sends the token and API version, and answers null for an unknown page", async () => {
    const h = harness([
      json(200, { id: "p1", url: "u", archived: false }),
      json(404, { code: "object_not_found" }),
    ]);
    expect(await h.port.getPage("p1")).toEqual({ id: "p1", url: "u", gone: false });
    expect(await h.port.getPage("p2")).toBeNull();
    const headers = h.calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
    expect(headers["notion-version"]).toBe(NOTION_VERSION);
  });

  it("waits for Retry-After on 429, and never repeats a write after a server error", async () => {
    const h = harness([json(429, {}, { "retry-after": "2" }), json(200, {})]);
    await h.port.updatePage("p1", {});
    expect(h.waits).toContain(2000);
    expect(h.calls).toHaveLength(2);

    const w = harness([json(502, { code: "bad_gateway" })]);
    await expect(w.port.updatePage("p1", {})).rejects.toBeInstanceOf(NotionError);
    expect(w.calls).toHaveLength(1);

    const r = harness([json(502, {}), json(200, { results: [], has_more: false })]);
    expect(await r.port.listChildren("b1")).toEqual([]);
    expect(r.calls).toHaveLength(2);
  });

  it("keeps the token out of error messages", async () => {
    const h = harness([json(401, { code: "unauthorized" })]);
    const err = await h.port.updatePage("p1", {}).catch((e: Error) => e);
    expect(err).toBeInstanceOf(NotionError);
    expect(String((err as Error).message)).not.toContain("secret-token");
  });
});
