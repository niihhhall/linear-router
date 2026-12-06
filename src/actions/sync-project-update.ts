/**
 * Project updates hub to client (operator, 2026-12-06): the posts on a project's Activity tab.
 *
 * A hub update in a linked project is copied to the client project with its health and a
 * `Posted by <name>:` line; edits update the copy. An update that starts with `[internal]` never
 * leaves the hub, and a shared update that turns internal, or is deleted, archived or moved out,
 * leaves a router note in the copy. Nothing is ever deleted. Client edits never come back. A copy
 * the client removed is not made again.
 *
 * The mapping keeps the hash of what the copy holds (`lastHash`) and the hub update's `updatedAt`
 * (`lastFields.hubUpdatedAt`), so the 15 minute catch-up reads no issues for unchanged updates.
 */

import type { LinearProjectUpdate } from "../adapters/linear-port.js";
import type { Link } from "../adapters/store-port.js";
import { isInternalComment } from "../domain/comments.js";
import { GuardrailError } from "../domain/errors.js";
import {
  copiedUpdateBody,
  UPDATE_NOTE_PRIVATE,
  UPDATE_NOTE_REMOVED,
  updateHash,
} from "../domain/project-updates.js";
import { checkWriteCaps } from "./caps.js";
import { linkTextFor } from "./link-text.js";
import type { SyncDeps } from "./sync-issue.js";

export interface SyncProjectUpdateInput {
  linkId: string;
  hubUpdateId: string;
  jobId?: string;
}

export type ProjectUpdateOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "hidden"
  | "removed"
  | "skipped_internal"
  | "skipped_no_mirror"
  | "skipped_not_linked";

export interface ProjectUpdateResult {
  outcome: ProjectUpdateOutcome;
  writes: number;
}

/**
 * Version of the copied text rules (Posted by line, issue link and id rewriting). Raise it when
 * those rules change, so the next resync or catch-up rewrites copies of unchanged updates.
 */
export const TEXT_RULES = 2;

/** How many of a project's newest updates the resync and the catch-up look at. */
export const RECENT_UPDATES = 10;

export async function syncProjectUpdateOut(
  input: SyncProjectUpdateInput,
  deps: SyncDeps,
): Promise<ProjectUpdateResult> {
  const link = await deps.store.getLink(input.linkId);
  if (!link) throw new GuardrailError(`link ${input.linkId} does not exist`);
  const hub = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .getProjectUpdate(input.hubUpdateId);
  return syncOne(link, input.hubUpdateId, hub, input.jobId, deps);
}

/** The newest hub updates of a link's project (resync and catch-up). Returns the total writes. */
export async function syncRecentProjectUpdates(
  linkId: string,
  jobId: string | undefined,
  deps: SyncDeps,
): Promise<number> {
  const link = await deps.store.getLink(linkId);
  if (!link) throw new GuardrailError(`link ${linkId} does not exist`);
  if (link.status !== "active" || link.clientProjectId === null) return 0;
  const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
  const updates = await hubPort.listProjectUpdates(link.hubProjectId, RECENT_UPDATES);
  let writes = 0;
  // Oldest first, so the copies appear in the same order as the originals.
  for (const u of [...updates].reverse()) {
    writes += (await syncOne(link, u.id, u, jobId, deps)).writes;
  }
  return writes;
}

async function syncOne(
  link: Link,
  hubUpdateId: string,
  hub: LinearProjectUpdate | null,
  jobId: string | undefined,
  deps: SyncDeps,
): Promise<ProjectUpdateResult> {
  const { registry, ports, store, guardrails, log } = deps;
  const now = deps.now ?? (() => new Date());
  if (link.status !== "active" || link.clientProjectId === null) {
    return { outcome: "skipped_not_linked", writes: 0 };
  }
  registry.assertWriteAllowed(link.clientSlug); // test mode before any read or write (R19)
  const clientPort = ports.forWorkspace(link.clientSlug);
  const clientProjectId = link.clientProjectId;
  const mapping = await store.findMappingByHubId(link.id, "project_update", hubUpdateId);
  let written = 0;
  const done = (outcome: ProjectUpdateOutcome): ProjectUpdateResult => {
    log.info("sync.project_update", { linkId: link.id, outcome, writes: written });
    return { outcome, writes: written };
  };
  const write = async (step: string, run: () => Promise<unknown>) => {
    await checkWriteCaps(store, guardrails, link.clientSlug, 1, now());
    await run();
    written += 1;
    await store.appendLog({ jobId: jobId ?? null, linkId: link.id, step, result: "ok" });
  };

  const internal = hub !== null && isInternalComment(hub.body, guardrails.internalCommentPrefix);
  const gone = hub === null || hub.archivedAt !== null || hub.projectId !== link.hubProjectId;

  if (gone || internal) {
    if (!mapping) return done(internal ? "skipped_internal" : "skipped_no_mirror");
    const text = internal ? UPDATE_NOTE_PRIVATE : UPDATE_NOTE_REMOVED;
    const hash = updateHash(text, null);
    if (mapping.lastHash === hash) return done("unchanged");
    const copy = await clientPort.getProjectUpdate(mapping.clientId);
    if (copy && copy.archivedAt === null) {
      await write("write.project_update.hide", () =>
        clientPort.updateProjectUpdate(mapping.clientId, { body: text }),
      );
    }
    await store.saveMapping({ ...mapping, lastHash: hash, lastWrittenAt: now() });
    return done(internal ? "hidden" : "removed");
  }

  const seen = mapping?.lastFields;
  if (mapping && seen?.hubUpdatedAt === hub.updatedAt && seen?.rules === TEXT_RULES) {
    return done("unchanged");
  }
  const body = copiedUpdateBody(
    hub.authorName,
    (await linkTextFor(hub.body, "hub", link, deps)) ?? "",
  );
  const hash = updateHash(body, hub.health);
  const lastFields = { hubUpdatedAt: hub.updatedAt, rules: TEXT_RULES };

  if (!mapping) {
    let createdId = "";
    await write("write.project_update.create", async () => {
      createdId = (
        await clientPort.createProjectUpdate({
          projectId: clientProjectId,
          body,
          health: hub.health,
        })
      ).id;
    });
    await store.saveMapping({
      linkId: link.id,
      entity: "project_update",
      hubId: hub.id,
      clientId: createdId,
      lastHash: hash,
      lastWrittenAt: now(),
      lastWrittenSide: "client",
      lastFields,
    });
    return done("created");
  }

  if (mapping.lastHash === hash) {
    await store.saveMapping({ ...mapping, lastFields });
    return done("unchanged");
  }
  const copy = await clientPort.getProjectUpdate(mapping.clientId);
  if (!copy || copy.archivedAt !== null) {
    // The client removed the copy: do not make it again.
    await store.saveMapping({ ...mapping, lastFields });
    return done("skipped_no_mirror");
  }
  await write("write.project_update.update", () =>
    clientPort.updateProjectUpdate(mapping.clientId, { body, health: hub.health }),
  );
  await store.saveMapping({ ...mapping, lastHash: hash, lastWrittenAt: now(), lastFields });
  return done("updated");
}
