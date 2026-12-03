/**
 * Postgres StorePort (Render Postgres in production). Database rules back up the code rules: unique
 * delivery ids (R4), one live link per hub project and per client project (R7), one hub item per
 * client item, and short step codes in the sync log (tech rule 8).
 */

import postgres, { type Sql } from "postgres";

type JSONValue = postgres.JSONValue;

import {
  type ConflictNote,
  DEFAULT_JOB_LEASE_MS,
  type EntityKind,
  type EntityMapping,
  type Job,
  type JobStatus,
  type Link,
  type LinkStatus,
  type LogResult,
  type Side,
  STEP_CODE,
  type StorePort,
  type SyncLogRow,
  type WorkspaceRecord,
} from "../adapters/store-port.js";
import { ConfigError, type ErrorCode, GuardrailError } from "../domain/errors.js";
import type { WorkspaceRole } from "../domain/registry.js";

interface WorkspaceRow {
  slug: string;
  role: WorkspaceRole;
  linear_org_id: string;
  router_user_id: string;
  test: boolean;
}

interface JobRow {
  id: string;
  delivery_id: string;
  source_slug: string;
  type: string;
  action: string;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  error_class: ErrorCode | null;
  created_at: Date;
  run_after: Date;
}

interface LinkRow {
  id: string;
  hub_project_id: string;
  client_slug: string;
  client_team_id: string;
  client_project_id: string | null;
  status: LinkStatus;
  confirmed_by: string | null;
  created_at: Date;
}

interface MappingRow {
  link_id: string;
  entity: EntityKind;
  hub_id: string;
  client_id: string;
  last_hash: string | null;
  last_written_at: Date | null;
  last_written_side: Side | null;
  last_fields: Record<string, unknown> | null;
}

interface LogRow {
  id: string | number;
  job_id: string | null;
  link_id: string | null;
  step: string;
  result: LogResult;
  error_class: ErrorCode | null;
  conflict: ConflictNote | null;
  at: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toWorkspace = (r: WorkspaceRow): WorkspaceRecord => ({
  slug: r.slug,
  role: r.role,
  linearOrgId: r.linear_org_id,
  routerUserId: r.router_user_id,
  test: r.test,
});

const toJob = (r: JobRow): Job => ({
  id: r.id,
  deliveryId: r.delivery_id,
  sourceSlug: r.source_slug,
  type: r.type,
  action: r.action,
  payload: r.payload,
  status: r.status,
  attempts: r.attempts,
  errorClass: r.error_class,
  createdAt: r.created_at,
  runAfter: r.run_after,
});

const toLink = (r: LinkRow): Link => ({
  id: r.id,
  hubProjectId: r.hub_project_id,
  clientSlug: r.client_slug,
  clientTeamId: r.client_team_id,
  clientProjectId: r.client_project_id,
  status: r.status,
  confirmedBy: r.confirmed_by,
  createdAt: r.created_at,
});

const toMapping = (r: MappingRow): EntityMapping => ({
  linkId: r.link_id,
  entity: r.entity,
  hubId: r.hub_id,
  clientId: r.client_id,
  lastHash: r.last_hash,
  lastWrittenAt: r.last_written_at,
  lastWrittenSide: r.last_written_side,
  ...(r.last_fields ? { lastFields: r.last_fields } : {}),
});

const toLog = (r: LogRow): SyncLogRow => ({
  id: Number(r.id),
  jobId: r.job_id,
  linkId: r.link_id,
  step: r.step,
  result: r.result,
  errorClass: r.error_class,
  conflict: r.conflict,
  at: r.at,
});

/** Turns database rule failures into router errors. Messages name rules and ids, never content. */
function translate(err: unknown): never {
  if (err instanceof postgres.PostgresError) {
    const rule = err.constraint_name ?? "";
    if (err.code === "23505" && rule.startsWith("links_one_live_per_")) {
      throw new GuardrailError(`a project already has a live link (R7, ${rule})`);
    }
    if (err.code === "23505" && rule === "entity_map_one_hub_item_per_client_item") {
      throw new GuardrailError("this client item is already mapped to another hub item");
    }
    if (
      err.code === "23503" &&
      (rule === "links_client_slug_fkey" || rule === "jobs_source_slug_fkey")
    ) {
      throw new ConfigError(`unknown workspace in the store (${rule}); record the workspace first`);
    }
    if (err.code === "23503") {
      throw new GuardrailError(`a referenced row does not exist (${rule})`);
    }
    if (err.code === "23514") {
      throw new GuardrailError(`a database check failed (${rule})`);
    }
  }
  throw err;
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    translate(err);
  }
}

export interface PostgresStoreOptions {
  /** Most open connections. Default 5. */
  max?: number;
}

/** Opens a pool to `url`. Call `close()` when the process stops. */
export function createPostgresStore(url: string, options: PostgresStoreOptions = {}): StorePort {
  const sql: Sql = postgres(url, { max: options.max ?? 5, onnotice: () => {}, idle_timeout: 30 });

  const requireRunning = async (id: string, update: () => Promise<{ id: string }[]>) => {
    if (!UUID.test(id)) throw new GuardrailError(`job ${id} is not running`);
    const rows = await guarded(update);
    if (rows.length === 0) throw new GuardrailError(`job ${id} is not running`);
  };

  return {
    async ping() {
      await sql`select 1`;
    },
    async upsertWorkspace(w) {
      await guarded(
        () => sql`
          insert into workspaces (slug, role, linear_org_id, router_user_id, test)
          values (${w.slug}, ${w.role}, ${w.linearOrgId}, ${w.routerUserId}, ${w.test})
          on conflict (slug) do update set
            role = excluded.role,
            linear_org_id = excluded.linear_org_id,
            router_user_id = excluded.router_user_id,
            test = excluded.test,
            updated_at = now()
        `,
      );
    },
    async getWorkspace(slug) {
      const rows = await sql<WorkspaceRow[]>`
        select slug, role, linear_org_id, router_user_id, test from workspaces where slug = ${slug}
      `;
      return rows[0] ? toWorkspace(rows[0]) : null;
    },

    async enqueueJob(job, runAfter) {
      const inserted = await guarded(
        () => sql<{ id: string }[]>`
          insert into jobs (delivery_id, source_slug, type, action, payload, run_after)
          values (
            ${job.deliveryId}, ${job.sourceSlug}, ${job.type}, ${job.action},
            ${sql.json((job.payload ?? null) as JSONValue)},
            coalesce(${runAfter ?? null}::timestamptz, now())
          )
          on conflict (delivery_id) do nothing
          returning id
        `,
      );
      if (inserted[0]) return { jobId: inserted[0].id, duplicate: false };
      const existing = await sql<
        { id: string }[]
      >`select id from jobs where delivery_id = ${job.deliveryId}`;
      if (!existing[0])
        throw new GuardrailError(`job for delivery ${job.deliveryId} could not be stored`);
      return { jobId: existing[0].id, duplicate: true };
    },

    async claimJob(now, leaseMs = DEFAULT_JOB_LEASE_MS) {
      const stuckBefore = new Date(now.getTime() - leaseMs);
      const rows = await sql<JobRow[]>`
        update jobs set status = 'running', attempts = attempts + 1, claimed_at = ${now}, updated_at = ${now}
        where id = (
          select id from jobs
          where (status = 'queued' and run_after <= ${now})
             or (status = 'running' and claimed_at <= ${stuckBefore})
          order by run_after, seq
          for update skip locked
          limit 1
        )
        returning *
      `;
      return rows[0] ? toJob(rows[0]) : null;
    },

    async getJob(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql<JobRow[]>`select * from jobs where id = ${id}`;
      return rows[0] ? toJob(rows[0]) : null;
    },
    async completeJob(id, status) {
      await requireRunning(
        id,
        () => sql<{ id: string }[]>`
          update jobs set status = ${status}, updated_at = now()
          where id = ${id} and status = 'running' returning id
        `,
      );
    },
    async retryJob(id, errorClass, runAfter) {
      await requireRunning(
        id,
        () => sql<{ id: string }[]>`
          update jobs set status = 'queued', error_class = ${errorClass}, run_after = ${runAfter},
            claimed_at = null, updated_at = now()
          where id = ${id} and status = 'running' returning id
        `,
      );
    },
    async failJob(id, errorClass) {
      await requireRunning(
        id,
        () => sql<{ id: string }[]>`
          update jobs set status = 'failed', error_class = ${errorClass}, updated_at = now()
          where id = ${id} and status = 'running' returning id
        `,
      );
    },

    async createLink(link) {
      const rows = await guarded(
        () => sql<LinkRow[]>`
          insert into links (hub_project_id, client_slug, client_team_id, client_project_id)
          values (${link.hubProjectId}, ${link.clientSlug}, ${link.clientTeamId}, ${link.clientProjectId ?? null})
          returning *
        `,
      );
      const row = rows[0];
      if (!row) throw new GuardrailError("link could not be stored");
      return toLink(row);
    },
    async getLink(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql<LinkRow[]>`select * from links where id = ${id}`;
      return rows[0] ? toLink(rows[0]) : null;
    },
    async findLiveLinkByHubProject(hubProjectId) {
      const rows = await sql<LinkRow[]>`
        select * from links where hub_project_id = ${hubProjectId} and status <> 'unlinked'
      `;
      return rows[0] ? toLink(rows[0]) : null;
    },
    async listLinks(filter = {}) {
      const rows = await sql<LinkRow[]>`
        select * from links
        where (${filter.all === true} or status <> 'unlinked')
          and (${filter.clientSlug ?? null}::text is null or client_slug = ${filter.clientSlug ?? null})
        order by created_at, id
      `;
      return rows.map(toLink);
    },
    async getCursor(linkId, side) {
      if (!UUID.test(linkId)) return null;
      const rows = await sql<{ last_seen_updated_at: Date }[]>`
        select last_seen_updated_at from cursors where link_id = ${linkId} and side = ${side}
      `;
      return rows[0]?.last_seen_updated_at ?? null;
    },
    async setCursor(linkId, side, lastSeenUpdatedAt) {
      if (!UUID.test(linkId)) throw new GuardrailError(`link ${linkId} does not exist`);
      await guarded(
        () => sql`
          insert into cursors (link_id, side, last_seen_updated_at)
          values (${linkId}, ${side}, ${lastSeenUpdatedAt})
          on conflict (link_id, side) do update set last_seen_updated_at = excluded.last_seen_updated_at
        `,
      );
    },
    async findLiveLinkByClientProject(clientSlug, clientProjectId) {
      const rows = await sql<LinkRow[]>`
        select * from links
        where client_slug = ${clientSlug} and client_project_id = ${clientProjectId} and status <> 'unlinked'
      `;
      return rows[0] ? toLink(rows[0]) : null;
    },
    async updateLink(id, patch) {
      if (!UUID.test(id)) throw new GuardrailError(`link ${id} does not exist`);
      const rows = await guarded(
        () => sql<LinkRow[]>`
          update links set
            status = coalesce(${patch.status ?? null}, status),
            client_project_id = coalesce(${patch.clientProjectId ?? null}, client_project_id),
            confirmed_by = coalesce(${patch.confirmedBy ?? null}, confirmed_by),
            updated_at = now()
          where id = ${id}
          returning *
        `,
      );
      const row = rows[0];
      if (!row) throw new GuardrailError(`link ${id} does not exist`);
      return toLink(row);
    },

    async saveMapping(m) {
      if (!UUID.test(m.linkId)) throw new GuardrailError(`link ${m.linkId} does not exist`);
      await guarded(
        () => sql`
          insert into entity_map (link_id, entity, hub_id, client_id, last_hash, last_written_at, last_written_side, last_fields)
          values (${m.linkId}, ${m.entity}, ${m.hubId}, ${m.clientId}, ${m.lastHash}, ${m.lastWrittenAt}, ${m.lastWrittenSide},
            ${m.lastFields ? sql.json(m.lastFields as JSONValue) : null})
          on conflict (link_id, entity, hub_id) do update set
            client_id = excluded.client_id,
            last_hash = excluded.last_hash,
            last_written_at = excluded.last_written_at,
            last_written_side = excluded.last_written_side,
            last_fields = case when ${m.lastFields === undefined} then entity_map.last_fields else excluded.last_fields end
        `,
      );
    },
    async findMappingByHubId(linkId, entity, hubId) {
      if (!UUID.test(linkId)) return null;
      const rows = await sql<MappingRow[]>`
        select * from entity_map where link_id = ${linkId} and entity = ${entity} and hub_id = ${hubId}
      `;
      return rows[0] ? toMapping(rows[0]) : null;
    },
    async findMappingByClientId(linkId, entity, clientId) {
      if (!UUID.test(linkId)) return null;
      const rows = await sql<MappingRow[]>`
        select * from entity_map where link_id = ${linkId} and entity = ${entity} and client_id = ${clientId}
      `;
      return rows[0] ? toMapping(rows[0]) : null;
    },

    async countWrites(clientSlug, since) {
      const rows = await sql<{ n: string }[]>`
        select count(*)::text as n from sync_log s join links l on l.id = s.link_id
        where l.client_slug = ${clientSlug} and s.result = 'ok' and s.step like 'write.%' and s.at >= ${since}
      `;
      return Number(rows[0]?.n ?? 0);
    },
    async countMappings(linkId, entity) {
      if (!UUID.test(linkId)) return 0;
      const rows = await sql<{ n: string }[]>`
        select count(*)::text as n from entity_map where link_id = ${linkId} and entity = ${entity}
      `;
      return Number(rows[0]?.n ?? 0);
    },

    async appendLog(entry) {
      if (!STEP_CODE.test(entry.step)) {
        throw new GuardrailError("sync log step must be a short code such as write.issue");
      }
      await guarded(
        () => sql`
          insert into sync_log (job_id, link_id, step, result, error_class, conflict)
          values (
            ${entry.jobId ?? null}, ${entry.linkId ?? null}, ${entry.step}, ${entry.result},
            ${entry.errorClass ?? null},
            ${entry.conflict ? sql.json(entry.conflict as unknown as JSONValue) : null}
          )
        `,
      );
    },
    async listLog(filter) {
      const rows = await sql<LogRow[]>`
        select * from sync_log
        where ${filter.jobId === undefined ? sql`true` : sql`job_id = ${filter.jobId}`}
          and ${filter.linkId === undefined ? sql`true` : sql`link_id = ${filter.linkId}`}
        order by id
      `;
      return rows.map(toLog);
    },

    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}
