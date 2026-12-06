/**
 * Issue relations on copies (operator, 2026-12-06): blocks, blocked by, related and duplicate go
 * Markeye to client only. Pure.
 *
 * A hub relation is copied when both of its issues have a copy in the same link, so a relation to
 * an internal or not yet copied issue never shows up. It is checked from both issues, so the order
 * in which issues are copied does not matter. AI `similar` suggestions are not copied. Nothing is
 * removed: a relation removed in the hub stays on the copies (no deletes).
 */

/** One issue relation: `issueId` blocks (or relates to, or duplicates) `relatedIssueId`. */
export interface IssueRelation {
  type: string;
  issueId: string;
  relatedIssueId: string;
}

export const COPIED_RELATION_TYPES: readonly string[] = ["blocks", "related", "duplicate"];

const key = (r: IssueRelation) =>
  r.type === "related"
    ? `related:${[r.issueId, r.relatedIssueId].sort().join(":")}`
    : `${r.type}:${r.issueId}:${r.relatedIssueId}`;

/**
 * The client relations to create. `clientIdOf` maps a hub issue id to its copy's id in this link,
 * or null. `existing` holds the relations the client issue already has.
 */
export function relationsToAdd(
  hubRelations: readonly IssueRelation[],
  clientIdOf: ReadonlyMap<string, string | null>,
  existing: readonly IssueRelation[],
): IssueRelation[] {
  const seen = new Set(existing.map(key));
  const out: IssueRelation[] = [];
  for (const r of hubRelations) {
    if (!COPIED_RELATION_TYPES.includes(r.type)) continue;
    const issueId = clientIdOf.get(r.issueId) ?? null;
    const relatedIssueId = clientIdOf.get(r.relatedIssueId) ?? null;
    if (!issueId || !relatedIssueId || issueId === relatedIssueId) continue;
    const copy = { type: r.type, issueId, relatedIssueId };
    if (seen.has(key(copy))) continue;
    seen.add(key(copy));
    out.push(copy);
  }
  return out;
}
