/**
 * The interface actions use to write client dashboards into Notion (Markeye to Notion only).
 * Actions import this, never the Notion API directly (tech rule 1).
 *
 * Blocks and property values use Notion's own JSON shapes; `domain/notion-dashboard.ts` builds them.
 */

import type { NotionBlock, NotionProperties } from "../domain/notion-blocks.js";

export type { NotionBlock, NotionProperties };

export interface NotionPageInfo {
  id: string;
  url: string;
  /** True when the page is archived or in the Notion trash. */
  gone: boolean;
}

export interface NotionDatabase {
  databaseId: string;
  dataSourceId: string;
  /** Property name to property id, read from the data source. */
  propertyIds: Record<string, string>;
}

/** Where a new view goes: a tab on a database, a widget on a dashboard view, or a new linked database on a page. */
export type NotionViewTarget =
  | { databaseId: string; first?: boolean }
  | { dashboardViewId: string }
  | { pageId: string; afterBlockId?: string };

export interface NotionPort {
  getPage(pageId: string): Promise<NotionPageInfo | null>;
  /** A page under a page (`parentPageId`) or a row in a database (`dataSourceId`). */
  createPage(input: {
    parent: { pageId: string } | { dataSourceId: string };
    properties: NotionProperties;
    icon?: string;
    coverUrl?: string;
    children?: NotionBlock[];
  }): Promise<{ id: string; url: string }>;
  updatePage(pageId: string, properties: NotionProperties): Promise<void>;
  /** Sets the page icon (an emoji) and cover image. */
  setPageLook(pageId: string, look: { icon?: string; coverUrl?: string }): Promise<void>;
  /** An inline database on a page, with one data source holding `properties` (the schema). */
  createDatabase(input: {
    parentPageId: string;
    title: string;
    properties: Record<string, unknown>;
  }): Promise<NotionDatabase>;
  /** Property name to property id of a data source. */
  getPropertyIds(dataSourceId: string): Promise<Record<string, string>>;
  /**
   * A view over a data source. A linked database view on a page returns the new database's id
   * (the block on the page); the other targets return null there.
   */
  createView(input: {
    target: NotionViewTarget;
    dataSourceId: string;
    name: string;
    type: string;
    configuration?: Record<string, unknown>;
    filter?: Record<string, unknown>;
  }): Promise<{ id: string; databaseId: string | null }>;
  /**
   * Direct children of a block or page: ids, block types, and whether an integration (the router)
   * created the block. Blocks a person added are never trashed by the router.
   */
  listChildren(blockId: string): Promise<{ id: string; type: string; byBot: boolean }[]>;
  /** Appends blocks (any number; sent in batches of 100), after `after` when given. */
  appendChildren(blockId: string, blocks: NotionBlock[], after?: string): Promise<void>;
  /** Moves one block to the Notion trash. Used only for blocks the router wrote itself. */
  trashBlock(blockId: string): Promise<void>;
}
