/**
 * Conflict rule for two way sync (R14, tech rule 7): newest `updatedAt` wins, per field. Pure.
 *
 * A field changed on one side only goes to the other side. A field changed on both sides to
 * different values goes to the side with the newer `updatedAt`, and that is a conflict. Equal
 * timestamps: the hub wins (the operator's main workspace). Same value on both sides: no write.
 */

import { MappingError } from "./errors.js";

export type Side = "hub" | "client";

/** Field names and timestamps only, never content (tech rule 8). */
export interface ConflictNote {
  fields: string[];
  hubUpdatedAt: string;
  clientUpdatedAt: string;
  winner: Side;
}

/** What one side changed since the last sync. */
export interface SideChange<F extends string = string> {
  /** Linear `updatedAt` of this side's entity, ISO 8601. */
  updatedAt: string;
  /** Fields this side changed, with their new values. Values are compared as JSON. */
  changed: Partial<Record<F, unknown>>;
}

export interface FieldDecision<F extends string = string> {
  field: F;
  /** The side whose value is kept. */
  winner: Side;
  /** True when both sides changed this field to different values. */
  conflict: boolean;
}

export interface ConflictResult<F extends string = string> {
  /** One entry per field that needs a write, sorted by field name. */
  decisions: FieldDecision<F>[];
  /** Fields to write to each side (the losing side gets the winner's value). Sorted. */
  writes: { hub: F[]; client: F[] };
  /** Null when no field conflicted. Goes to the sync log as `result: "conflict"`. */
  conflict: ConflictNote | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function resolveFields<F extends string>(
  hub: SideChange<F>,
  client: SideChange<F>,
): ConflictResult<F> {
  const hubAt = Date.parse(hub.updatedAt);
  const clientAt = Date.parse(client.updatedAt);
  if (Number.isNaN(hubAt) || Number.isNaN(clientAt)) {
    throw new MappingError("a conflict check got a bad updatedAt");
  }
  const newer: Side = clientAt > hubAt ? "client" : "hub";
  const fields = [
    ...new Set([...Object.keys(hub.changed), ...Object.keys(client.changed)]),
  ].sort() as F[];

  const decisions: FieldDecision<F>[] = [];
  for (const field of fields) {
    const inHub = Object.hasOwn(hub.changed, field);
    const inClient = Object.hasOwn(client.changed, field);
    if (inHub && inClient) {
      if (same(hub.changed[field], client.changed[field])) continue;
      decisions.push({ field, winner: newer, conflict: true });
    } else {
      decisions.push({ field, winner: inHub ? "hub" : "client", conflict: false });
    }
  }

  const conflicting = decisions.filter((d) => d.conflict).map((d) => d.field as string);
  return {
    decisions,
    writes: {
      hub: decisions.filter((d) => d.winner === "client").map((d) => d.field),
      client: decisions.filter((d) => d.winner === "hub").map((d) => d.field),
    },
    conflict:
      conflicting.length === 0
        ? null
        : {
            fields: conflicting,
            hubUpdatedAt: hub.updatedAt,
            clientUpdatedAt: client.updatedAt,
            winner: newer,
          },
  };
}
