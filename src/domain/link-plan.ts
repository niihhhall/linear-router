/**
 * Link rules (R5, R7, R28). Pure: no Linear calls.
 *
 * A hub project names its client with one `client:<slug>` project label. Linking to an existing
 * client project matches open, non-internal issues by normalized title (operator choice A,
 * 2026-12-03). A title used more than once on either side is never matched and waits for the
 * operator. The plan hash lets the operator confirm exactly the plan they saw.
 */

import { createHash } from "node:crypto";
import { GuardrailError } from "./errors.js";

export interface PlanIssue {
  id: string;
  /** Human id such as `MARKEYE-12`. */
  identifier: string;
  title: string;
  /** Linear state type: backlog, unstarted, started, completed, canceled, triage. */
  stateType: string;
  labelNames: string[];
}

export interface MatchPlan {
  matched: { hub: PlanIssue; client: PlanIssue }[];
  /** Copied to the client after the operator confirms. */
  hubOnly: PlanIssue[];
  /** Stay in the client project; copied to the hub from Phase 2. */
  clientOnly: PlanIssue[];
  /** Not matched; wait for the operator. */
  duplicateTitles: { title: string; hub: PlanIssue[]; client: PlanIssue[] }[];
  skipped: { hubClosed: number; hubInternal: number; clientClosed: number; clientInternal: number };
  /** Short id of this exact plan (12 hex characters). */
  hash: string;
}

const CLIENT_LABEL = /^client:(.*)$/i;
const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
const CLOSED_STATES = new Set(["completed", "canceled"]);

/** Trim, lowercase and collapse spaces, so small typing differences still match. */
export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/** True when one label has this name, case ignored. */
export function hasLabel(labelNames: readonly string[], name: string): boolean {
  const wanted = name.toLowerCase();
  return labelNames.some((l) => l.toLowerCase() === wanted);
}

/** The client slug from `client:<slug>` labels. Two different clients on one project: GuardrailError. */
export function clientSlugFromLabels(labelNames: readonly string[]): string | null {
  const slugs = new Set<string>();
  for (const name of labelNames) {
    const m = CLIENT_LABEL.exec(name.trim());
    if (!m) continue;
    const slug = (m[1] ?? "").trim().toLowerCase();
    if (!SLUG.test(slug)) throw new GuardrailError(`project label "${name}" is not client:<slug>`);
    slugs.add(slug);
  }
  if (slugs.size > 1) {
    throw new GuardrailError(
      `a project can have one client label only, found ${[...slugs].sort().join(", ")} (R7)`,
    );
  }
  return slugs.values().next().value ?? null;
}

const byIdentifier = (a: PlanIssue, b: PlanIssue) =>
  a.identifier.localeCompare(b.identifier, "en", { numeric: true });

function usable(issues: readonly PlanIssue[], internalLabel: string) {
  let closed = 0;
  let internal = 0;
  const open: PlanIssue[] = [];
  for (const i of issues) {
    if (hasLabel(i.labelNames, internalLabel)) internal += 1;
    else if (CLOSED_STATES.has(i.stateType)) closed += 1;
    else open.push(i);
  }
  const byTitle = new Map<string, PlanIssue[]>();
  for (const i of [...open].sort(byIdentifier)) {
    const key = normalizeTitle(i.title);
    byTitle.set(key, [...(byTitle.get(key) ?? []), i]);
  }
  return { closed, internal, byTitle };
}

export function buildMatchPlan(
  hubIssues: readonly PlanIssue[],
  clientIssues: readonly PlanIssue[],
  options: { internalLabel: string },
): MatchPlan {
  const hub = usable(hubIssues, options.internalLabel);
  const client = usable(clientIssues, options.internalLabel);
  const matched: MatchPlan["matched"] = [];
  const hubOnly: PlanIssue[] = [];
  const clientOnly: PlanIssue[] = [];
  const duplicateTitles: MatchPlan["duplicateTitles"] = [];

  const titles = [...new Set([...hub.byTitle.keys(), ...client.byTitle.keys()])].sort();
  for (const title of titles) {
    const h = hub.byTitle.get(title) ?? [];
    const c = client.byTitle.get(title) ?? [];
    if (h.length > 1 || c.length > 1) duplicateTitles.push({ title, hub: h, client: c });
    else if (h[0] && c[0]) matched.push({ hub: h[0], client: c[0] });
    else if (h[0]) hubOnly.push(h[0]);
    else if (c[0]) clientOnly.push(c[0]);
  }
  matched.sort((a, b) => byIdentifier(a.hub, b.hub));
  hubOnly.sort(byIdentifier);
  clientOnly.sort(byIdentifier);

  const shape = {
    matched: matched.map((m) => [m.hub.id, m.client.id]),
    hubOnly: hubOnly.map((i) => i.id),
    clientOnly: clientOnly.map((i) => i.id),
    duplicates: duplicateTitles.map((d) => [d.hub.map((i) => i.id), d.client.map((i) => i.id)]),
  };
  const hash = createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 12);

  return {
    matched,
    hubOnly,
    clientOnly,
    duplicateTitles,
    skipped: {
      hubClosed: hub.closed,
      hubInternal: hub.internal,
      clientClosed: client.closed,
      clientInternal: client.internal,
    },
    hash,
  };
}
