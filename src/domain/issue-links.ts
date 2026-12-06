/**
 * Issue links inside copied text (descriptions, project body, comments, documents). Pure.
 *
 * Text copied into the other workspace keeps its own words, but a link to an issue of the source
 * workspace would open the wrong workspace (and, from a client, name hub issues). So a link to a
 * source issue that has a copy becomes a link to that copy; a link to an issue with no copy becomes
 * its plain identifier, so no link points into the other workspace. Markdown links
 * `[ESP-4](https://linear.app/markeye/issue/ESP-4/slug)` and bare links are both handled.
 */

/** The copy of a linked issue. With its title the link gets a slug, like links Linear makes. */
export interface IssueRef {
  identifier: string;
  title: string;
}

/** Source identifier (for example `ESP-4`) to its copy (identifier or ref), or null when it has no copy. */
export type IdentifierMap = ReadonlyMap<string, string | IssueRef | null>;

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

const IDENT = "[A-Za-z][A-Za-z0-9]{0,9}-\\d+";

function linkPattern(urlKey: string): string {
  const key = urlKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `https://linear\\.app/${key}/issue/(${IDENT})(?:/[A-Za-z0-9._~%-]*)?`;
}

/** Identifiers of source issues linked in `text`, upper case, once each. */
export function linkedIdentifiers(text: string | null, fromKey: string): string[] {
  if (!text) return [];
  const re = new RegExp(linkPattern(fromKey), "gi");
  return [...new Set([...text.matchAll(re)].map((m) => (m[1] ?? "").toUpperCase()))];
}

export function rewriteIssueLinks(
  text: string | null,
  fromKey: string,
  toKey: string,
  map: IdentifierMap,
): string | null {
  if (!text) return text;
  const url = linkPattern(fromKey);
  const target = (ident: string) => map.get(ident.toUpperCase()) ?? null;
  // Markdown links first, so their text follows the link.
  const md = new RegExp(`\\[([^\\]\\n]{0,200})\\]\\(${url}\\)`, "gi");
  let out = text.replace(md, (_all, label: string, ident: string) => {
    const copy = target(ident);
    if (!copy) return label;
    const shown = label.toUpperCase() === ident.toUpperCase() ? identOf(copy) : label;
    return `[${shown}](${copyUrl(toKey, copy)})`;
  });
  const bare = new RegExp(url, "gi");
  out = out.replace(bare, (_all, ident: string) => {
    const copy = target(ident);
    return copy ? copyUrl(toKey, copy) : ident.toUpperCase();
  });
  return out;
}
