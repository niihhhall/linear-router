/**
 * Project update rules (the posts on a project's Activity tab). Pure: no Linear calls.
 *
 * Project updates go hub to client only (operator, 2026-12-06). A copy starts with a
 * `Posted by <name>:` line, because Linear shows the router app as the author, then the original
 * text with its issue links pointed at the copies. An update that starts with `[internal]` never
 * leaves the hub. Nothing is ever deleted: a removed or newly internal update leaves a note.
 */

import { createHash } from "node:crypto";
import { assertNoDashes, cleanDashes } from "./text.js";

/** The text of the client copy: a Posted by line, an empty line, then the update text. */
export function copiedUpdateBody(authorName: string | null, body: string): string {
  const header = cleanDashes(`Posted by ${authorName?.trim() || "a Markeye member"}:`);
  assertNoDashes(header);
  return `${header}\n\n${body}`;
}

/** Hash of what the copy should hold, so a repeat or an unchanged update writes nothing. */
export function updateHash(body: string, health: string | null): string {
  return createHash("sha256")
    .update(`${health ?? ""}\n${body}`)
    .digest("hex");
}

function note(text: string): string {
  const clean = cleanDashes(text);
  assertNoDashes(clean);
  return clean;
}

/** Replaces the copy's text when the hub update is deleted, archived or moved out. */
export const UPDATE_NOTE_REMOVED = note(
  "Workspace Router: this project update was removed in the shared project.",
);
/** Replaces the copy's text when the hub update became internal. */
export const UPDATE_NOTE_PRIVATE = note(
  "Workspace Router: this project update is no longer shared with this workspace.",
);
