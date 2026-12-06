/**
 * Issue links and issue ids inside copied text (descriptions, project body, comments, documents,
 * project updates). Pure.
 *
 * Text copied into the other workspace keeps its own words, but a link to an issue of the source
 * workspace would open the wrong workspace (and, from a client, name hub issues). A plain id such
 * as `ESP-7` is just as wrong: Linear links it to the other workspace's own ESP-7. So:
 * - a link to a source issue with a copy points to the copy, with the copy's title slug, so Linear
 *   shows the title; with no copy it becomes the id in code format, which Linear does not link;
 * - a plain id of a source issue becomes the copy's id; with no copy it goes in code format;
 * - a word that only looks like an id (for example `GSTR-1`, no such source issue) is left alone,
 *   and so is anything inside code spans, links and addresses.
 */

/**
 * Version of the copied text rules. It is part of the content hashes of copies, so raising it
 * makes the next resync or catch-up rewrite copies of unchanged items once.
 * 2: link titles and plain ids (2026-12-06).
 * 3: labels the client team lacked are added once they exist (2026-12-06).
 */
export const TEXT_RULES = 3;

/** The copy of a linked issue. With its title the link gets a slug, like links Linear makes. */
export interface IssueRef {
  identifier: string;
  title: string;
}

/**
 * Source issue id (upper case, for example `ESP-4`) to its copy (identifier or ref), or null when
 * the source issue has no copy. Ids that are not source issues are left out of the map.
 */
export type IdentifierMap = ReadonlyMap<string, string | IssueRef | null>;

const IDENT = "[A-Za-z][A-Za-z0-9]{0,9}-\\d+";
/** A plain id: upper case, not part of a longer word, path or id. */
const PLAIN = "(?<![\\w/.\\-])([A-Z][A-Z0-9]{0,9}-\\d+)(?![\\w\\-])";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Linear style url slug of an issue title: `T27 GSTR-1, 2B` becomes `t27-gstr-1-2b`. */
export function issueSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-");
  return slug.slice(0, 80).replace(/^-+|-+$/g, "");
}

function copyUrl(toKey: string, copy: string | IssueRef): string {
  if (typeof copy === "string") return `https://linear.app/${toKey}/issue/${copy}`;
  const slug = issueSlug(copy.title);
  const base = `https://linear.app/${toKey}/issue/${copy.identifier}`;
  return slug ? `${base}/${slug}` : base;
}

const identOf = (copy: string | IssueRef) => (typeof copy === "string" ? copy : copy.identifier);
const code = (ident: string) => `\`${ident}\``;

function urlPattern(urlKey: string): string {
  return `https://linear\\.app/${escapeRe(urlKey)}/issue/(${IDENT})(?:/[A-Za-z0-9._~%-]*)?`;
}

/** Code spans, markdown links and addresses: plain ids inside them are never touched. */
const SKIP = "`[^`\\n]*`|\\[[^\\]\\n]{0,200}\\]\\([^)\\s]*\\)|https?://[^\\s)\\]>]+";

/** Ids in links to the source workspace, upper case, once each. */
function linkIds(text: string, fromKey: string): string[] {
  const re = new RegExp(urlPattern(fromKey), "gi");
  return [...text.matchAll(re)].map((m) => (m[1] ?? "").toUpperCase());
}

/** Plain ids outside code spans, links and addresses, once each. */
function plainIds(text: string): string[] {
  const re = new RegExp(`${SKIP}|${PLAIN}`, "g");
  return [...text.matchAll(re)].map((m) => m[1]).filter((id): id is string => id !== undefined);
}

/**
 * Candidate source ids in `text`, upper case, once each: ids in links to the source workspace and
 * plain ids. The caller looks each up; ids that are not source issues stay out of the map.
 */
export function linkedIdentifiers(text: string | null, fromKey: string): string[] {
  if (!text) return [];
  return [...new Set([...linkIds(text, fromKey), ...plainIds(text)])];
}

export function rewriteIssueLinks(
  text: string | null,
  fromKey: string,
  toKey: string,
  map: IdentifierMap,
): string | null {
  if (!text) return text;
  const url = urlPattern(fromKey);
  const target = (ident: string) => map.get(ident.toUpperCase()) ?? null;
  // Plain ids first, outside code spans, links and addresses (the links are rewritten after).
  const plain = new RegExp(`${SKIP}|${PLAIN}`, "g");
  let out = text.replace(plain, (all, ident?: string) => {
    if (ident === undefined || !map.has(ident)) return all;
    const copy = target(ident);
    return copy ? identOf(copy) : code(ident);
  });
  // Markdown links next, so their text follows the link.
  const md = new RegExp(`\\[([^\\]\\n]{0,200})\\]\\(${url}\\)`, "gi");
  out = out.replace(md, (_all, label: string, ident: string) => {
    const copy = target(ident);
    const isId = label.toUpperCase() === ident.toUpperCase();
    if (!copy) return isId ? code(ident.toUpperCase()) : label;
    return `[${isId ? identOf(copy) : label}](${copyUrl(toKey, copy)})`;
  });
  const bare = new RegExp(url, "gi");
  return out.replace(bare, (_all, ident: string) => {
    const copy = target(ident);
    return copy ? copyUrl(toKey, copy) : code(ident.toUpperCase());
  });
}
