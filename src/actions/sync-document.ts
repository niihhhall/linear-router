/**
 * Project documents both ways (T22, R26).
 *
 * A document in a linked project is copied to the other project (title and content), and edits go
 * both ways per field (newest `updatedAt` wins, conflicts in the sync log). A hub document whose
 * title starts with `[internal]` never leaves the hub. When the original is deleted, archived or
 * moved out, its copy gets `[Removed] ` in front of the title; when a shared hub document turns
 * internal, the client copy also loses its text (a router note instead). When only the copy is
 * removed, the original is left alone and sync stops. Nothing is ever deleted.
 *
 * The mapping's `lastWrittenSide` is the side that holds the copy and never changes after create.
 */

import type { LinearDocument } from "../adapters/linear-port.js";
import type { EntityMapping } from "../adapters/store-port.js";
import { GuardrailError } from "../domain/errors.js";
import {
  DOCUMENT_SYNC_FIELDS,
  type DocumentValues,
  documentCompare,
  isInternalTitle,
  parseDocumentSnapshot,
  REMOVED_HASH,
  removedTitle,
} from "../domain/project-sync.js";
import { assertNoDashes, cleanDashes } from "../domain/text.js";
import { planFields } from "../domain/two-way.js";
import { checkWriteCaps } from "./caps.js";
import { linkTextFor } from "./link-text.js";
import type { SyncDeps } from "./sync-issue.js";

export interface SyncDocumentInput {
  linkId: string;
  source: "hub" | "client";
  documentId: string;
  jobId?: string;
}

export type DocumentOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "removed"
  | "copy_removed"
  | "skipped_internal"
  | "skipped_no_mirror"
  | "skipped_not_linked";

export interface DocumentResult {
  outcome: DocumentOutcome;
  writes: number;
}

const note = (text: string) => {
  const clean = cleanDashes(text);
  assertNoDashes(clean);
  return clean;
};
export const DOCUMENT_NOTE_PRIVATE = note(
  "Workspace Router: this document is no longer shared with this workspace.",
);

const values = (d: LinearDocument): DocumentValues => ({ title: d.title, content: d.content });

export async function syncDocument(
  input: SyncDocumentInput,
  deps: SyncDeps,
): Promise<DocumentResult> {
  const { registry, ports, store, guardrails, log } = deps;
  const now = deps.now ?? (() => new Date());
  const link = await store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  if (link.status !== "active" || link.clientProjectId === null) {
    return { outcome: "skipped_not_linked", writes: 0 };
  }
  registry.assertWriteAllowed(link.clientSlug); // test mode before any read or write (R19)
  const hubSlug = registry.hub().slug;
  const hubPort = ports.forWorkspace(hubSlug);
  const clientPort = ports.forWorkspace(link.clientSlug);
  const portOf = (side: "hub" | "client") => (side === "hub" ? hubPort : clientPort);
  const projectOf = (side: "hub" | "client") =>
    side === "hub" ? link.hubProjectId : (link.clientProjectId ?? "");
  const other = input.source === "hub" ? "client" : "hub";
  const prefix = guardrails.internalCommentPrefix;

  const doc = await portOf(input.source).getDocument(input.documentId);
  const mapping =
    input.source === "hub"
      ? await store.findMappingByHubId(link.id, "document", input.documentId)
      : await store.findMappingByClientId(link.id, "document", input.documentId);
  if (mapping?.lastHash === REMOVED_HASH) return { outcome: "unchanged", writes: 0 };
  const copySide = mapping?.lastWrittenSide ?? other;
  const idOn = (m: EntityMapping, side: "hub" | "client") =>
    side === "hub" ? m.hubId : m.clientId;

  let written = 0;
  /** Test mode hub rule (R19), checked before the first write of this sync. */
  const assertHub = async () => {
    if (!registry.isTestMode()) return;
    const project = await hubPort.getProject(link.hubProjectId);
    registry.assertWriteAllowed(hubSlug, { hubProjectName: project?.name ?? null });
  };
  const write = async (side: "hub" | "client", step: string, run: () => Promise<unknown>) => {
    if (side === "hub") await assertHub();
    await checkWriteCaps(store, guardrails, link.clientSlug, 1, now());
    await run();
    written += 1;
    await store.appendLog({ jobId: input.jobId ?? null, linkId: link.id, step, result: "ok" });
  };
  const stepFor = (side: "hub" | "client", action: string) =>
    side === "hub" ? `write.hub.document.${action}` : `write.document.${action}`;
  const done = (outcome: DocumentOutcome): DocumentResult => {
    log.info("sync.document", { linkId: link.id, source: input.source, outcome, writes: written });
    return { outcome, writes: written };
  };

  // The internal rule guards hub originals only: a hub copy of a client document is private anyway.
  const internal =
    input.source === "hub" &&
    copySide === "client" &&
    doc !== null &&
    isInternalTitle(doc.title, prefix);
  const gone =
    doc === null ||
    doc.trashed ||
    doc.archivedAt !== null ||
    doc.projectId !== projectOf(input.source) ||
    internal;

  if (gone) {
    if (!mapping) return done(internal ? "skipped_internal" : "skipped_no_mirror");
    if (input.source === copySide) {
      // Only the copy was removed: leave the original alone and stop syncing this document.
      await store.saveMapping({ ...mapping, lastHash: REMOVED_HASH });
      return done("copy_removed");
    }
    const copyId = idOn(mapping, copySide);
    const copy = await portOf(copySide).getDocument(copyId);
    if (copy) {
      const update: { title: string; content?: string } = { title: removedTitle(copy.title) };
      if (internal) update.content = DOCUMENT_NOTE_PRIVATE;
      await write(copySide, stepFor(copySide, "removed"), () =>
        portOf(copySide).updateDocument(copyId, update),
      );
    }
    await store.saveMapping({ ...mapping, lastHash: REMOVED_HASH, lastWrittenAt: now() });
    return done("removed");
  }

  if (!mapping) {
    const v = values(doc);
    const copied = (await linkTextFor(v.content, input.source, link, deps)) ?? "";
    let createdId = "";
    await write(other, stepFor(other, "create"), async () => {
      createdId = (
        await portOf(other).createDocument({
          projectId: projectOf(other),
          title: v.title,
          content: copied,
        })
      ).id;
    });
    await store.saveMapping({
      linkId: link.id,
      entity: "document",
      hubId: input.source === "hub" ? doc.id : createdId,
      clientId: input.source === "hub" ? createdId : doc.id,
      lastHash: null,
      lastWrittenAt: now(),
      lastWrittenSide: other,
      lastFields: {
        hub: other === "hub" ? { title: v.title, content: copied } : v,
        client: other === "client" ? { title: v.title, content: copied } : v,
      },
    });
    return done("created");
  }

  const otherDoc = await portOf(other).getDocument(idOn(mapping, other));
  if (!otherDoc || otherDoc.trashed || otherDoc.archivedAt !== null) {
    // The other side's document is gone; its own webhook handles it. Nothing to copy into.
    return done("skipped_no_mirror");
  }
  const hubDoc = input.source === "hub" ? doc : otherDoc;
  const clientDoc = input.source === "hub" ? otherDoc : doc;
  const snap = parseDocumentSnapshot(mapping.lastFields);
  const hv = values(hubDoc);
  const cv = values(clientDoc);
  const plan = planFields(
    DOCUMENT_SYNC_FIELDS,
    {
      now: documentCompare(hv),
      before: snap ? documentCompare(snap.hub) : null,
      updatedAt: hubDoc.updatedAt,
    },
    {
      now: documentCompare(cv),
      before: snap ? documentCompare(snap.client) : null,
      updatedAt: clientDoc.updatedAt,
    },
    input.source,
  );
  if (plan.conflict) {
    await store.appendLog({
      jobId: input.jobId ?? null,
      linkId: link.id,
      step: "conflict.document",
      result: "conflict",
      conflict: plan.conflict,
    });
  }
  const toClient: { title?: string; content?: string } = {};
  const toHub: { title?: string; content?: string } = {};
  const hubAfter = { ...hv };
  const clientAfter = { ...cv };
  for (const f of plan.writes.client) {
    const value =
      f === "title" ? hv.title : ((await linkTextFor(hv.content, "hub", link, deps)) ?? "");
    toClient[f] = value;
    clientAfter[f] = value;
  }
  for (const f of plan.writes.hub) {
    const value =
      f === "title" ? cv.title : ((await linkTextFor(cv.content, "client", link, deps)) ?? "");
    toHub[f] = value;
    hubAfter[f] = value;
  }
  if (Object.keys(toHub).length > 0) await assertHub();
  if (Object.keys(toClient).length > 0) {
    await write("client", "write.document.update", () =>
      clientPort.updateDocument(clientDoc.id, toClient),
    );
  }
  if (Object.keys(toHub).length > 0) {
    await write("hub", "write.hub.document.update", () => hubPort.updateDocument(hubDoc.id, toHub));
  }
  if (written > 0 || !snap) {
    await store.saveMapping({
      ...mapping,
      lastWrittenAt: now(),
      lastFields: { hub: hubAfter, client: clientAfter },
    });
  }
  return done(written > 0 ? "updated" : "unchanged");
}
