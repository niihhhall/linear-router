/**
 * Echo guard (R13, tech rule 6), usable in both directions. Pure.
 *
 * A webhook is the router's own write coming back when its actor is the router's app user in the
 * workspace it came from, or when its content hash equals the last hash the router wrote to that
 * side for that link and entity. The stored hash is always the hash of what was written on
 * `lastWrittenSide`.
 */

import type { Side } from "./conflict.js";

export type EchoReason = "router_actor" | "same_hash";

/** The last write the router made for one link and entity (fields of `EntityMapping`). */
export interface LastWrite {
  lastHash: string | null;
  lastWrittenSide: Side | null;
}

/** True when the webhook actor is the router's own app user in the workspace it came from. */
export function isRouterActor(
  actorId: string | null | undefined,
  routerUserId: string | null | undefined,
): boolean {
  return (
    typeof actorId === "string" &&
    typeof routerUserId === "string" &&
    actorId !== "" &&
    actorId === routerUserId
  );
}

/** True when `hash` is what the router last wrote to `side` for this link and entity. */
export function matchesLastWrite(
  last: LastWrite | null | undefined,
  side: Side,
  hash: string,
): boolean {
  return (
    last != null &&
    last.lastHash !== null &&
    last.lastWrittenSide === side &&
    last.lastHash === hash
  );
}

/** Why a webhook from `side` is the router's own write coming back, or null. Actor check first. */
export function echoReason(input: {
  actorId: string | null | undefined;
  routerUserId: string | null | undefined;
  side: Side;
  last?: LastWrite | null;
  /** Hash of the content as it now is on `side`, in the same form the router stores. */
  hash?: string | null;
}): EchoReason | null {
  if (isRouterActor(input.actorId, input.routerUserId)) return "router_actor";
  if (typeof input.hash === "string" && matchesLastWrite(input.last, input.side, input.hash)) {
    return "same_hash";
  }
  return null;
}
