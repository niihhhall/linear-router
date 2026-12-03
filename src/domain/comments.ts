/**
 * Comment rules (R9, R10). Pure: no Linear calls.
 *
 * A comment that starts with `[internal]` never leaves the hub. A copied comment starts with a
 * `From <name>:` line (router text, dashes cleaned), then the original text exactly as written.
 */

import { createHash } from "node:crypto";
import { assertNoDashes, cleanDashes } from "./text.js";

/** True when the comment text starts with the internal prefix, case and outer spaces ignored. */
export function isInternalComment(body: string, prefix: string): boolean {
  return body.trimStart().toLowerCase().startsWith(prefix.toLowerCase());
}

/** The text of the mirror comment: a From line, an empty line, then the original text. */
export function copiedCommentBody(authorName: string | null, body: string): string {
  const header = cleanDashes(`From ${authorName?.trim() || "a Markeye member"}:`);
  assertNoDashes(header);
  return `${header}\n\n${body}`;
}

export function commentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function note(text: string): string {
  const clean = cleanDashes(text);
  assertNoDashes(clean);
  return clean;
}

/** Replaces the mirror text when the hub comment is deleted. Nothing is ever deleted (R11). */
export const COMMENT_NOTE_REMOVED = note(
  "Workspace Router: this comment was removed in the shared project.",
);
/** Replaces the mirror text when the hub comment became internal (R10). */
export const COMMENT_NOTE_PRIVATE = note(
  "Workspace Router: this comment is no longer shared with this workspace.",
);
