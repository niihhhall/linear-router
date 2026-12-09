/** In-memory Notion for action tests: pages, databases, views and blocks, plus a write log. */

import type { NotionBlock, NotionPort } from "../../src/adapters/notion-port.js";

export interface FakePage {
  id: string;
  parent: string;
  properties: Record<string, unknown>;
  gone: boolean;
}

export interface FakeNotion extends NotionPort {
  pages: Map<string, FakePage>;
  /** Children of a page or block, in order. */
  children: Map<string, { id: string; type: string; block: NotionBlock; byPerson?: boolean }[]>;
  views: {
    databaseId: string;
    name: string;
    type: string;
    configuration: Record<string, unknown>;
  }[];
  /** Every write call, by name. */
  writes: string[];
}

export function fakeNotion(): FakeNotion {
  let n = 0;
  const id = (p: string) => {
    n += 1;
    return `${p}-${n}`;
  };
  const pages = new Map<string, FakePage>();
  const children = new Map<
    string,
    { id: string; type: string; block: NotionBlock; byPerson?: boolean }[]
  >();
  const views: FakeNotion["views"] = [];
  const writes: string[] = [];
  const add = (parent: string, blocks: NotionBlock[], after?: string) => {
    const list = children.get(parent) ?? [];
    const made = blocks.map((b) => ({ id: id("block"), type: String(b.type), block: b }));
    const found = after ? list.findIndex((c) => c.id === after) : -1;
    list.splice(found >= 0 ? found + 1 : list.length, 0, ...made);
    children.set(parent, list);
  };
  return {
    pages,
    children,
    views,
    writes,
    getPage: async (pageId) => {
      const p = pages.get(pageId);
      return p ? { id: p.id, url: `https://notion.so/${p.id}`, gone: p.gone } : null;
    },
    createPage: async (input) => {
      writes.push("createPage");
      const pid = id("page");
      const parent = "pageId" in input.parent ? input.parent.pageId : input.parent.dataSourceId;
      pages.set(pid, {
        id: pid,
        parent,
        properties: structuredClone(input.properties),
        gone: false,
      });
      add(pid, input.children ?? []);
      return { id: pid, url: `https://notion.so/${pid}` };
    },
    updatePage: async (pageId, properties) => {
      writes.push("updatePage");
      const p = pages.get(pageId);
      if (p) Object.assign(p.properties, structuredClone(properties));
    },
    createDatabase: async (input) => {
      writes.push("createDatabase");
      const databaseId = id("db");
      add(input.parentPageId, [{ type: "child_database" }]);
      const propertyIds: Record<string, string> = {};
      for (const name of Object.keys(input.properties)) propertyIds[name] = `prop-${name}`;
      return { databaseId, dataSourceId: `ds-${databaseId}`, propertyIds };
    },
    createView: async (input) => {
      writes.push("createView");
      const t = input.target;
      const where =
        "databaseId" in t ? t.databaseId : "dashboardViewId" in t ? t.dashboardViewId : t.pageId;
      views.push({
        databaseId: where,
        name: input.name,
        type: input.type,
        configuration: input.configuration ?? {},
      });
      if ("pageId" in t) {
        const dbId = id("db");
        const list = children.get(t.pageId) ?? [];
        const at = t.afterBlockId ? list.findIndex((c) => c.id === t.afterBlockId) : -1;
        list.splice(at >= 0 ? at + 1 : list.length, 0, {
          id: dbId,
          type: "child_database",
          block: {},
        });
        children.set(t.pageId, list);
        return { id: id("view"), databaseId: dbId };
      }
      return { id: id("view"), databaseId: null };
    },
    setPageLook: async () => {
      writes.push("setPageLook");
    },
    getPropertyIds: async () => ({ Name: "prop-Name", Status: "prop-Status", Stage: "prop-Stage" }),
    listChildren: async (blockId) =>
      (children.get(blockId) ?? []).map((c) => ({
        id: c.id,
        type: c.type,
        byBot: c.byPerson !== true,
      })),
    appendChildren: async (blockId, blocks, after) => {
      writes.push("appendChildren");
      add(blockId, blocks, after);
    },
    trashBlock: async (blockId) => {
      writes.push("trashBlock");
      for (const [k, list] of children) {
        children.set(
          k,
          list.filter((c) => c.id !== blockId),
        );
      }
    },
  };
}
