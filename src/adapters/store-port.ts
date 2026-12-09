/**
 * The interface actions use to keep router state: workspaces, the job queue, links, the entity map
 * and the sync log. Postgres in production, an in-memory store in tests (same contract tests).
 *
 * State errors (a second live link, a job that is not running, an unknown link) are GuardrailError.
 * An unknown workspace is ConfigError.
 */

import type { ConflictNote, Side } from "../domain/conflict.js";
import type { ErrorCode } from "../domain/errors.js";

export type { ConflictNote, Side } from "../domain/conflict.js";

import type { WorkspaceRole } from "../domain/registry.js";

export interface WorkspaceRecord {
  slug: string;
  role: WorkspaceRole;
  linearOrgId: string;
  /** The router's own app user in this workspace (echo guard, R13). */
  routerUserId: string;
  test: boolean;
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "skipped";

export interface NewJob {
  /** Linear webhook delivery id: the idempotency key for intake (tech rule 2, R4). */
  deliveryId: string;
  sourceSlug: string;
  /** Linear webhook type, for example `Issue` or `Comment`. */
  type: string;
  /** Linear webhook action, for example `create`, `update` or `remove`. */
  action: string;
  payload: unknown;
}

export interface Job extends NewJob {
  id: string;
  status: JobStatus;
  attempts: number;
  errorClass: ErrorCode | null;
  createdAt: Date;
  runAfter: Date;
}

export type LinkStatus = "proposed" | "active" | "paused" | "unlinked";

/** A link is live in every status except `unlinked`. */
export const LIVE_LINK_STATUSES: readonly LinkStatus[] = ["proposed", "active", "paused"];

export interface NewLink {
  hubProjectId: string;
  clientSlug: string;
  clientTeamId: string;
  /** Null until the mirror project exists (new project), or the existing project (R28). */
  clientProjectId?: string | null;
}

export interface Link {
  id: string;
  hubProjectId: string;
  clientSlug: string;
  clientTeamId: string;
  clientProjectId: string | null;
  status: LinkStatus;
  confirmedBy: string | null;
  createdAt: Date;
}

export interface LinkPatch {
  status?: LinkStatus;
  clientProjectId?: string;
  confirmedBy?: string;
}

export type EntityKind =
  | "issue"
  | "comment"
  | "milestone"
  | "label"
  | "state"
  | "document"
  | "cycle"
  | "project"
  | "project_update"
  | "notion_dashboard"
  | "notion_issue";

export interface EntityMapping {
  linkId: string;
  entity: EntityKind;
  hubId: string;
  clientId: string;
  /** Content hash of the last write, for the echo guard (R13). */
  lastHash: string | null;
  lastWrittenAt: Date | null;
  lastWrittenSide: Side | null;
  /**
   * Last synced field values of both sides (two way baseline, R14). Left out on save: the stored
   * value is kept. Null on save: cleared. Left out on read when none is stored.
   */
  lastFields?: Record<string, unknown> | null;
}

export type LogResult = "ok" | "skipped" | "failed" | "conflict";

export interface SyncLogEntry {
  jobId?: string | null;
  linkId?: string | null;
  /** A short code such as `write.issue`. */
  step: string;
  result: LogResult;
  errorClass?: ErrorCode | null;
  conflict?: ConflictNote | null;
}

export interface SyncLogRow {
  id: number;
  jobId: string | null;
  linkId: string | null;
  step: string;
  result: LogResult;
  errorClass: ErrorCode | null;
  conflict: ConflictNote | null;
  at: Date;
}

export interface EnqueueResult {
  jobId: string;
  /** True when this delivery id was stored before; nothing new was queued. */
  duplicate: boolean;
}

export interface StorePort {
  /** Resolves when the store answers; rejects when it is down (`/healthz`). */
  ping(): Promise<void>;

  upsertWorkspace(workspace: WorkspaceRecord): Promise<void>;
  getWorkspace(slug: string): Promise<WorkspaceRecord | null>;

  /** Stores one job per delivery id (R4). A repeat returns the first job and `duplicate: true`. */
  enqueueJob(job: NewJob, runAfter?: Date): Promise<EnqueueResult>;
  /**
   * Takes the oldest ready job (queued and due, or running for longer than `leaseMs` after a crash),
   * marks it running and counts the attempt. Two workers never get the same job.
   */
  claimJob(now: Date, leaseMs?: number): Promise<Job | null>;
  getJob(id: string): Promise<Job | null>;
  completeJob(id: string, status: "done" | "skipped"): Promise<void>;
  retryJob(id: string, errorClass: ErrorCode, runAfter: Date): Promise<void>;
  failJob(id: string, errorClass: ErrorCode): Promise<void>;

  /** A hub project and a client project may each have one live link only (R7). */
  createLink(link: NewLink): Promise<Link>;
  getLink(id: string): Promise<Link | null>;
  findLiveLinkByHubProject(hubProjectId: string): Promise<Link | null>;
  /** Links, oldest first; live ones only unless `all` (MCP `list_workspaces`, `sync_status`, T14). */
  listLinks(filter?: { clientSlug?: string; all?: boolean }): Promise<Link[]>;
  /** The live link of one client project in one client workspace (sync back, R12). */
  findLiveLinkByClientProject(clientSlug: string, clientProjectId: string): Promise<Link | null>;
  updateLink(id: string, patch: LinkPatch): Promise<Link>;

  /** Saves or updates the mapping for one hub item. One client item maps to one hub item. */
  saveMapping(mapping: EntityMapping): Promise<void>;
  findMappingByHubId(
    linkId: string,
    entity: EntityKind,
    hubId: string,
  ): Promise<EntityMapping | null>;
  findMappingByClientId(
    linkId: string,
    entity: EntityKind,
    clientId: string,
  ): Promise<EntityMapping | null>;

  /** Ok `write.*` sync log rows for links of this client workspace since a time (hourly cap, R18). */
  countWrites(clientSlug: string, since: Date): Promise<number>;
  /** Mappings of one kind on one link (test mode issue limit, R19). */
  countMappings(linkId: string, entity: EntityKind): Promise<number>;

  /** Catch-up cursor (T16): the newest `updatedAt` seen on one side of a link, or null. */
  getCursor(linkId: string, side: Side): Promise<Date | null>;
  setCursor(linkId: string, side: Side, lastSeenUpdatedAt: Date): Promise<void>;

  appendLog(entry: SyncLogEntry): Promise<void>;
  listLog(filter: { jobId?: string; linkId?: string }): Promise<SyncLogRow[]>;

  close(): Promise<void>;
}

/** A sync log step is a short code (`write.issue`), so no free text can reach the log. */
export const STEP_CODE = /^[a-z][a-z0-9._-]{0,63}$/;

/** Default time after which a running job counts as stuck and may be claimed again. */
export const DEFAULT_JOB_LEASE_MS = 10 * 60 * 1000;
