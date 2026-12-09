/**
 * Rewrites issue links in text copied to the other side of a link (see `domain/issue-links.ts`).
 *
 * Links to source issues and plain source issue ids point to the copies (or become the id in code
 * format when there is no copy). Each candidate id is looked up once in the source workspace; an
 * id that is not a source issue is left alone. Workspace url keys come from Linear once per
 * process. Reads only.
 */

import type { Link, Side } from "../adapters/store-port.js";
import {
  type IdentifierMap,
  type IssueRef,
  issueSlug,
  linkedIdentifiers,
  rewriteIssueLinks,
} from "../domain/issue-links.js";
import type { SyncDeps } from "./sync-issue.js";

const urlKeys = new Map<string, string>();

async function urlKeyOf(deps: SyncDeps, slug: string): Promise<string> {
  const known = urlKeys.get(slug);
  if (known) return known;
  const key = (await deps.ports.forWorkspace(slug).viewer()).urlKey;
  urlKeys.set(slug, key);
  return key;
}

/** Rewrites the issue links of `text`, written on `from`, for the other side of `link`. */
export async function linkTextFor(
  text: string | null,
  from: Side,
  link: Link,
  deps: SyncDeps,
): Promise<string | null> {
  if (!text) return text;
  const hubSlug = deps.registry.hub().slug;
  const fromSlug = from === "hub" ? hubSlug : link.clientSlug;
  const toSlug = from === "hub" ? link.clientSlug : hubSlug;
  const fromKey = await urlKeyOf(deps, fromSlug);
  const idents = linkedIdentifiers(text, fromKey);
  if (idents.length === 0) return text;
  const toKey = await urlKeyOf(deps, toSlug);
  const fromPort = deps.ports.forWorkspace(fromSlug);
  const toPort = deps.ports.forWorkspace(toSlug);
  const map = new Map<string, IssueRef | null>();
  for (const ident of idents) {
    const source = await fromPort.findIssueByIdentifier(ident);
    if (!source) continue; // not an issue of the source workspace: leave the text alone
    const mapping =
      from === "hub"
        ? await deps.store.findMappingByHubId(link.id, "issue", source.id)
        : await deps.store.findMappingByClientId(link.id, "issue", source.id);
    const otherId = mapping ? (from === "hub" ? mapping.clientId : mapping.hubId) : null;
    const other = otherId ? await toPort.getIssue(otherId) : null;
    map.set(ident, other ? { identifier: other.identifier, title: other.title } : null);
  }
  return rewriteIssueLinks(text, fromKey, toKey, map as IdentifierMap);
}

/** The Linear address of an issue in workspace `slug`, with its title slug. */
export async function issueUrlIn(
  deps: SyncDeps,
  slug: string,
  issue: { identifier: string; title: string },
): Promise<string> {
  const key = await urlKeyOf(deps, slug);
  const s = issueSlug(issue.title);
  return `https://linear.app/${key}/issue/${issue.identifier}${s ? `/${s}` : ""}`;
}

/** For tests: forget the cached url keys. */
export function resetUrlKeys(): void {
  urlKeys.clear();
}
