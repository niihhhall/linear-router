/**
 * Cycle matching (T23, R27). Pure.
 *
 * Linear makes a team's cycles from its cycle schedule; the API cannot create one, and the router
 * never changes team cycles. So a hub cycle maps to the client team cycle with the same start and
 * end day (same name first), else to the client cycle that holds the hub cycle's start, else to none.
 */

import type { IssueCycle } from "./mapping.js";

const day = (iso: string) => iso.slice(0, 10);
const norm = (name: string | null) => (name ?? "").trim().toLowerCase();

export function matchCycle(
  hub: IssueCycle,
  clientCycles: readonly IssueCycle[],
): IssueCycle | null {
  const sameDays = clientCycles.filter(
    (c) => day(c.startsAt) === day(hub.startsAt) && day(c.endsAt) === day(hub.endsAt),
  );
  const exact = sameDays.find((c) => norm(c.name) === norm(hub.name)) ?? sameDays[0];
  if (exact) return exact;
  const start = Date.parse(hub.startsAt);
  return (
    clientCycles.find((c) => Date.parse(c.startsAt) <= start && start < Date.parse(c.endsAt)) ??
    null
  );
}
