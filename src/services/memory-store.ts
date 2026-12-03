/**
 * In-memory StorePort for unit tests. Same rules as Postgres (the shared contract tests check both).
 * Not for production: state is lost when the process ends.
 */

import { randomUUID } from "node:crypto";
import {
  DEFAULT_JOB_LEASE_MS,
  type EntityKind,
  type EntityMapping,
  type Job,
  LIVE_LINK_STATUSES,
  type Link,
  STEP_CODE,
  type StorePort,
  type SyncLogRow,
  type WorkspaceRecord,
} from "../adapters/store-port.js";
import { ConfigError, GuardrailError } from "../domain/errors.js";

interface StoredJob extends Job {
  seq: number;
  claimedAt: Date | null;
}

const copy = <T>(value: T): T => structuredClone(value);
const isLive = (link: Link) => LIVE_LINK_STATUSES.includes(link.status);

export function createMemoryStore(): StorePort {
  const workspaces = new Map<string, WorkspaceRecord>();
  const jobs = new Map<string, StoredJob>();
  const jobsByDelivery = new Map<string, string>();
  const links = new Map<string, Link>();
  const mappings = new Map<string, EntityMapping>();
  const cursors = new Map<string, Date>();
  const log: SyncLogRow[] = [];
  let seq = 0;

  const mapKey = (linkId: string, entity: EntityKind, hubId: string) =>
    `${linkId}|${entity}|${hubId}`;

  const requireWorkspace = (slug: string) => {
    if (!workspaces.has(slug)) throw new ConfigError(`unknown workspace "${slug}" in the store`);
  };

  const running = (id: string): StoredJob => {
    const job = jobs.get(id);
    if (job?.status !== "running") {
      throw new GuardrailError(`job ${id} is not running`);
    }
    return job;
  };

  const publicJob = ({ seq: _seq, claimedAt: _claimed, ...job }: StoredJob): Job => copy(job);

  return {
    async ping() {},
    async upsertWorkspace(workspace) {
      workspaces.set(workspace.slug, copy(workspace));
    },
    async getWorkspace(slug) {
      const found = workspaces.get(slug);
      return found ? copy(found) : null;
    },

    async enqueueJob(input, runAfter) {
      const existing = jobsByDelivery.get(input.deliveryId);
      if (existing) return { jobId: existing, duplicate: true };
      requireWorkspace(input.sourceSlug);
      const id = randomUUID();
      const now = new Date();
      seq += 1;
      jobs.set(id, {
        ...copy(input),
        id,
        seq,
        status: "queued",
        attempts: 0,
        errorClass: null,
        createdAt: now,
        runAfter: runAfter ? new Date(runAfter) : now,
        claimedAt: null,
      });
      jobsByDelivery.set(input.deliveryId, id);
      return { jobId: id, duplicate: false };
    },

    async claimJob(now, leaseMs = DEFAULT_JOB_LEASE_MS) {
      const stuckBefore = now.getTime() - leaseMs;
      const ready = [...jobs.values()]
        .filter(
          (j) =>
            (j.status === "queued" && j.runAfter.getTime() <= now.getTime()) ||
            (j.status === "running" && (j.claimedAt?.getTime() ?? 0) <= stuckBefore),
        )
        .sort((a, b) => a.runAfter.getTime() - b.runAfter.getTime() || a.seq - b.seq);
      const next = ready[0];
      if (!next) return null;
      next.status = "running";
      next.attempts += 1;
      next.claimedAt = new Date(now);
      return publicJob(next);
    },

    async getJob(id) {
      const job = jobs.get(id);
      return job ? publicJob(job) : null;
    },
    async completeJob(id, status) {
      running(id).status = status;
    },
    async retryJob(id, errorClass, runAfter) {
      const job = running(id);
      job.status = "queued";
      job.errorClass = errorClass;
      job.runAfter = new Date(runAfter);
      job.claimedAt = null;
    },
    async failJob(id, errorClass) {
      const job = running(id);
      job.status = "failed";
      job.errorClass = errorClass;
    },

    async createLink(input) {
      requireWorkspace(input.clientSlug);
      const live = [...links.values()].filter(isLive);
      if (live.some((l) => l.hubProjectId === input.hubProjectId)) {
        throw new GuardrailError(`hub project ${input.hubProjectId} already has a live link (R7)`);
      }
      const clientProjectId = input.clientProjectId ?? null;
      if (
        clientProjectId !== null &&
        live.some((l) => l.clientSlug === input.clientSlug && l.clientProjectId === clientProjectId)
      ) {
        throw new GuardrailError(`client project ${clientProjectId} already has a live link (R7)`);
      }
      const link: Link = {
        id: randomUUID(),
        hubProjectId: input.hubProjectId,
        clientSlug: input.clientSlug,
        clientTeamId: input.clientTeamId,
        clientProjectId,
        status: "proposed",
        confirmedBy: null,
        createdAt: new Date(),
      };
      links.set(link.id, link);
      return copy(link);
    },
    async getLink(id) {
      const link = links.get(id);
      return link ? copy(link) : null;
    },
    async findLiveLinkByHubProject(hubProjectId) {
      const link = [...links.values()].find((l) => isLive(l) && l.hubProjectId === hubProjectId);
      return link ? copy(link) : null;
    },
    async listLinks(filter = {}) {
      return [...links.values()]
        .filter(
          (l) =>
            (filter.all || isLive(l)) && (!filter.clientSlug || l.clientSlug === filter.clientSlug),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((l) => copy(l));
    },
    async getCursor(linkId, side) {
      const at = cursors.get(`${linkId}:${side}`);
      return at ? new Date(at.getTime()) : null;
    },
    async setCursor(linkId, side, lastSeenUpdatedAt) {
      if (!links.has(linkId)) throw new GuardrailError(`link ${linkId} does not exist`);
      cursors.set(`${linkId}:${side}`, new Date(lastSeenUpdatedAt.getTime()));
    },
    async findLiveLinkByClientProject(clientSlug, clientProjectId) {
      const link = [...links.values()].find(
        (l) => isLive(l) && l.clientSlug === clientSlug && l.clientProjectId === clientProjectId,
      );
      return link ? copy(link) : null;
    },
    async updateLink(id, patch) {
      const link = links.get(id);
      if (!link) throw new GuardrailError(`link ${id} does not exist`);
      const next: Link = { ...link, ...patch };
      if (isLive(next) && next.clientProjectId !== null) {
        const clash = [...links.values()].some(
          (l) =>
            l.id !== id &&
            isLive(l) &&
            l.clientSlug === next.clientSlug &&
            l.clientProjectId === next.clientProjectId,
        );
        if (clash)
          throw new GuardrailError(
            `client project ${next.clientProjectId} already has a live link (R7)`,
          );
      }
      links.set(id, next);
      return copy(next);
    },

    async saveMapping(mapping) {
      if (!links.has(mapping.linkId))
        throw new GuardrailError(`link ${mapping.linkId} does not exist`);
      const clash = [...mappings.values()].find(
        (m) =>
          m.linkId === mapping.linkId &&
          m.entity === mapping.entity &&
          m.clientId === mapping.clientId &&
          m.hubId !== mapping.hubId,
      );
      if (clash) {
        throw new GuardrailError(
          `client ${mapping.entity} ${mapping.clientId} is already mapped to another hub item`,
        );
      }
      const key = mapKey(mapping.linkId, mapping.entity, mapping.hubId);
      const next = copy(mapping);
      const kept = mapping.lastFields === undefined ? mappings.get(key)?.lastFields : undefined;
      if (kept !== undefined) next.lastFields = kept;
      if (next.lastFields === null) delete next.lastFields;
      mappings.set(key, next);
    },
    async findMappingByHubId(linkId, entity, hubId) {
      const found = mappings.get(mapKey(linkId, entity, hubId));
      return found ? copy(found) : null;
    },
    async findMappingByClientId(linkId, entity, clientId) {
      const found = [...mappings.values()].find(
        (m) => m.linkId === linkId && m.entity === entity && m.clientId === clientId,
      );
      return found ? copy(found) : null;
    },

    async countWrites(clientSlug, since) {
      return log.filter(
        (r) =>
          r.result === "ok" &&
          r.step.startsWith("write.") &&
          r.at.getTime() >= since.getTime() &&
          r.linkId !== null &&
          links.get(r.linkId)?.clientSlug === clientSlug,
      ).length;
    },
    async countMappings(linkId, entity) {
      return [...mappings.values()].filter((m) => m.linkId === linkId && m.entity === entity)
        .length;
    },

    async appendLog(entry) {
      if (!STEP_CODE.test(entry.step)) {
        throw new GuardrailError("sync log step must be a short code such as write.issue");
      }
      log.push({
        id: log.length + 1,
        jobId: entry.jobId ?? null,
        linkId: entry.linkId ?? null,
        step: entry.step,
        result: entry.result,
        errorClass: entry.errorClass ?? null,
        conflict: entry.conflict ? copy(entry.conflict) : null,
        at: new Date(),
      });
    },
    async listLog(filter) {
      return log
        .filter((r) => filter.jobId === undefined || r.jobId === filter.jobId)
        .filter((r) => filter.linkId === undefined || r.linkId === filter.linkId)
        .map(copy);
    },

    async close() {},
  };
}
