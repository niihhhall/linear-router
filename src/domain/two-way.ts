/**
 * Two way issue fields (T11, R12, R14). Pure.
 *
 * Title, description, priority, estimate, due date and state go both ways. Labels, assignee and
 * parent stay hub owned (hub to client only). The snapshot holds the last synced values of both
 * sides; a side changed a field when its value now differs from its own snapshot. The conflict
 * rule (`resolveFields`) then decides per field. States are compared by name and type on each side,
 * so different state names in the two teams never look like a change.
 */

import { z } from "zod";
import { type ConflictResult, resolveFields, type SideChange } from "./conflict.js";
import type { HubIssue } from "./mapping.js";

export const TWO_WAY_FIELDS = [
  "title",
  "description",
  "priority",
  "estimate",
  "dueDate",
  "state",
] as const;
export type TwoWayField = (typeof TWO_WAY_FIELDS)[number];

export interface IssueFields {
  title: string;
  description: string | null;
  priority: number;
  estimate: number | null;
  dueDate: string | null;
  state: { name: string; type: string };
}

/** Last synced values of both sides, stored in `entity_map.last_fields`. */
export interface IssueSnapshot {
  hub: IssueFields;
  client: IssueFields;
}

const Fields = z.object({
  title: z.string(),
  description: z.string().nullable(),
  priority: z.number(),
  estimate: z.number().nullable(),
  dueDate: z.string().nullable(),
  state: z.object({ name: z.string(), type: z.string() }),
});
const Snapshot = z.object({ hub: Fields, client: Fields });

export function issueFields(issue: HubIssue): IssueFields {
  return {
    title: issue.title,
    description: issue.description,
    priority: issue.priority,
    estimate: issue.estimate,
    dueDate: issue.dueDate,
    state: { name: issue.state.name, type: issue.state.type },
  };
}

/** The stored snapshot, or null when none is stored or it does not fit (then a baseline is taken). */
export function parseSnapshot(raw: unknown): IssueSnapshot | null {
  const parsed = Snapshot.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const stateKey = (s: { name: string; type: string }) => ({
  name: s.name.toLowerCase(),
  type: s.type,
});

/** Fields whose value now differs from the snapshot of the same side. */
export function changedFields(
  now: IssueFields,
  before: IssueFields,
): Partial<Record<TwoWayField, unknown>> {
  const changed: Partial<Record<TwoWayField, unknown>> = {};
  for (const field of TWO_WAY_FIELDS) {
    const a = field === "state" ? stateKey(now.state) : now[field];
    const b = field === "state" ? stateKey(before.state) : before[field];
    if (!same(a, b)) changed[field] = a;
  }
  return changed;
}

/** One side of a generic two way record: values now, values at the last sync (null: none yet). */
export interface SideValues<F extends string> {
  now: Record<F, unknown>;
  before: Record<F, unknown> | null;
  updatedAt: string;
}

/**
 * The same rule as `planIssueSync` for any record (T12 project details and milestones, T22
 * documents). Callers pass values in compare form (for example a status as lower case name and type).
 */
export function planFields<F extends string>(
  fields: readonly F[],
  hub: SideValues<F>,
  client: SideValues<F>,
  source: "hub" | "client",
): ConflictResult<F> {
  const changed = (side: SideValues<F>, isSource: boolean): Partial<Record<F, unknown>> => {
    const out: Partial<Record<F, unknown>> = {};
    for (const f of fields) {
      if (side.before ? !same(side.now[f], side.before[f]) : isSource) out[f] = side.now[f];
    }
    return out;
  };
  return resolveFields(
    { updatedAt: hub.updatedAt, changed: changed(hub, source === "hub") },
    { updatedAt: client.updatedAt, changed: changed(client, source === "client") },
  );
}

/**
 * Decides which fields go where. With no snapshot, the side that sent the change counts as having
 * changed every field (the other side as unchanged), so a first two way pass never loses that change.
 */
export function planIssueSync(
  hub: HubIssue,
  client: HubIssue,
  snapshot: IssueSnapshot | null,
  source: "hub" | "client",
): ConflictResult<TwoWayField> {
  const hubNow = issueFields(hub);
  const clientNow = issueFields(client);
  const all = (f: IssueFields): Partial<Record<TwoWayField, unknown>> =>
    Object.fromEntries(
      TWO_WAY_FIELDS.map((k) => [k, k === "state" ? stateKey(f.state) : f[k]]),
    ) as Partial<Record<TwoWayField, unknown>>;
  const hubChange: SideChange<TwoWayField> = {
    updatedAt: hub.updatedAt,
    changed: snapshot ? changedFields(hubNow, snapshot.hub) : source === "hub" ? all(hubNow) : {},
  };
  const clientChange: SideChange<TwoWayField> = {
    updatedAt: client.updatedAt,
    changed: snapshot
      ? changedFields(clientNow, snapshot.client)
      : source === "client"
        ? all(clientNow)
        : {},
  };
  return resolveFields(hubChange, clientChange);
}
