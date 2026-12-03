/**
 * Copy one hub comment to the mirror issue (R9), or hide it again (R10, R11).
 *
 * The link is found from the comment's issue. A comment is copied only when its issue is shared,
 * not internal, and has a live mirror. The mirror text is a `From <name>:` line plus the original
 * text; it is written only when it changed. A deleted comment, or one that now starts with
 * `[internal]`, gets its mirror text replaced by a router note. Nothing is ever deleted.
 */

import {
  COMMENT_NOTE_PRIVATE,
  COMMENT_NOTE_REMOVED,
  commentHash,
  copiedCommentBody,
  isInternalComment,
} from "../domain/comments.js";
import { matchesLastWrite } from "../domain/echo.js";
import { GuardrailError } from "../domain/errors.js";
import { hasLabel } from "../domain/link-plan.js";
import { checkWriteCaps } from "./caps.js";
import { CANCELED_HASH, type SyncDeps } from "./sync-issue.js";

export interface SyncCommentInput {
  hubCommentId: string;
  hubIssueId: string;
  jobId?: string;
}

export type CommentOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "redacted"
  | "skipped_internal"
  | "skipped_no_mirror"
  | "skipped_not_linked";

export interface CommentResult {
  outcome: CommentOutcome;
  writes: number;
  clientCommentId?: string;
}

/** Hash stored for a hidden mirror comment, so the note is written once. */
const REDACTED_HASH = "redacted";

export async function syncCommentOut(
  input: SyncCommentInput,
  deps: SyncDeps,
): Promise<CommentResult> {
  const { registry, ports, store, guardrails, log } = deps;
  const now = deps.now ?? (() => new Date());
  const hubPort = ports.forWorkspace(registry.hub().slug);

  const issue = await hubPort.getIssue(input.hubIssueId);
  if (!issue || issue.projectId === null) return { outcome: "skipped_not_linked", writes: 0 };
  const link = await store.findLiveLinkByHubProject(issue.projectId);
  if (link?.status !== "active") return { outcome: "skipped_not_linked", writes: 0 };
  registry.assertWriteAllowed(link.clientSlug); // test mode before any write (R19)

  if (hasLabel(issue.labelNames, guardrails.internalLabel))
    return { outcome: "skipped_internal", writes: 0 };
  const issueMirror = await store.findMappingByHubId(link.id, "issue", issue.id);
  if (!issueMirror || issueMirror.lastHash === CANCELED_HASH)
    return { outcome: "skipped_no_mirror", writes: 0 };

  const comment = await hubPort.getComment(input.hubCommentId);
  if (comment && comment.issueId !== issue.id) {
    throw new GuardrailError(`comment ${input.hubCommentId} does not belong to issue ${issue.id}`);
  }
  const mapping = await store.findMappingByHubId(link.id, "comment", input.hubCommentId);
  const clientPort = ports.forWorkspace(link.clientSlug);
  const fields = { linkId: link.id, hubCommentId: input.hubCommentId, client: link.clientSlug };
  const logWrite = (step: string) =>
    store.appendLog({ jobId: input.jobId ?? null, linkId: link.id, step, result: "ok" });
  const save = (clientId: string, lastHash: string) =>
    store.saveMapping({
      linkId: link.id,
      entity: "comment",
      hubId: input.hubCommentId,
      clientId,
      lastHash,
      lastWrittenAt: now(),
      lastWrittenSide: "client",
    });

  const internal =
    comment !== null && isInternalComment(comment.body, guardrails.internalCommentPrefix);
  if (comment === null || internal) {
    if (!mapping)
      return { outcome: internal ? "skipped_internal" : "skipped_no_mirror", writes: 0 };
    if (mapping.lastHash === REDACTED_HASH)
      return { outcome: "unchanged", writes: 0, clientCommentId: mapping.clientId };
    await checkWriteCaps(store, guardrails, link.clientSlug, 1, now());
    await clientPort.updateComment(
      mapping.clientId,
      internal ? COMMENT_NOTE_PRIVATE : COMMENT_NOTE_REMOVED,
    );
    await logWrite("write.comment.redact");
    await save(mapping.clientId, REDACTED_HASH);
    log.info("sync.comment", { ...fields, clientCommentId: mapping.clientId, outcome: "redacted" });
    return { outcome: "redacted", writes: 1, clientCommentId: mapping.clientId };
  }

  const body = copiedCommentBody(comment.authorName, comment.body);
  const hash = commentHash(body);
  if (mapping && matchesLastWrite(mapping, "client", hash))
    return { outcome: "unchanged", writes: 0, clientCommentId: mapping.clientId };

  await checkWriteCaps(store, guardrails, link.clientSlug, 1, now());
  let clientCommentId: string;
  let outcome: CommentOutcome;
  if (mapping) {
    await clientPort.updateComment(mapping.clientId, body);
    await logWrite("write.comment.update");
    clientCommentId = mapping.clientId;
    outcome = "updated";
  } else {
    clientCommentId = (await clientPort.createComment({ issueId: issueMirror.clientId, body })).id;
    await logWrite("write.comment.create");
    outcome = "created";
  }
  await save(clientCommentId, hash);
  log.info("sync.comment", { ...fields, clientCommentId, outcome });
  return { outcome, writes: 1, clientCommentId };
}
