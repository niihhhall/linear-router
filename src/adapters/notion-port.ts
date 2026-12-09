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

export interface NotionPort {
  getPage(pageId: string): Promise<NotionPageInfo | null>;
  /** A page under a page (`parentPageId`) or a row in a database (`dataSourceId`). */
  createPage(input: {
    parent: { pageId: string } | { dataSourceId: string };
    properties: NotionProperties;
    icon?: string;
    children?: NotionBlock[];
  }): Promise<{ id: string; url: string }>;
  updatePage(pageId: string, properties: NotionProperties): Promise<void>;
  /** An inline database on a page, with one data source holding `properties` (the schema). */
  createDatabase(input: {
    parentPageId: string;
    title: string;
    properties: Record<string, unknown>;
  }): Promise<NotionDatabase>;
  /** A view on a database, placed first in the view tabs. */
  createView(input: {
    databaseId: string;
    dataSourceId: string;
    name: string;
    configuration: Record<string, unknown>;
  }): Promise<{ id: string }>;
  /** Direct children of a block or page: ids and block types. */
  listChildren(blockId: string): Promise<{ id: string; type: string }[]>;
  /** Appends blocks (any number; sent in batches of 100), after `after` when given. */
  appendChildren(blockId: string, blocks: NotionBlock[], after?: string): Promise<void>;
  /** Moves one block to the Notion trash. Used only for blocks the router wrote itself. */
  trashBlock(blockId: string): Promise<void>;
}
