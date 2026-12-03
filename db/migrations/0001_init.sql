-- 0001_init: router state (T04). Never edit after it has run; add a new migration instead.

create table workspaces (
  slug text primary key check (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
  role text not null check (role in ('hub', 'client')),
  linear_org_id text not null,
  router_user_id text not null,
  test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table links (
  id uuid primary key default gen_random_uuid(),
  hub_project_id text not null,
  client_slug text not null references workspaces (slug),
  client_team_id text not null,
  client_project_id text,
  status text not null default 'proposed'
    check (status in ('proposed', 'active', 'paused', 'unlinked')),
  confirmed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- R7: a hub project has at most one live link, and a client project belongs to one hub project.
create unique index links_one_live_per_hub_project
  on links (hub_project_id) where status <> 'unlinked';
create unique index links_one_live_per_client_project
  on links (client_slug, client_project_id)
  where status <> 'unlinked' and client_project_id is not null;

create table entity_map (
  link_id uuid not null references links (id),
  entity text not null
    check (entity in ('issue', 'comment', 'milestone', 'label', 'state', 'document', 'cycle')),
  hub_id text not null,
  client_id text not null,
  last_hash text,
  last_written_at timestamptz,
  last_written_side text check (last_written_side in ('hub', 'client')),
  primary key (link_id, entity, hub_id),
  constraint entity_map_one_hub_item_per_client_item unique (link_id, entity, client_id)
);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  -- R4: one job per Linear webhook delivery.
  delivery_id text not null unique,
  source_slug text not null references workspaces (slug),
  type text not null,
  action text not null,
  payload jsonb not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  error_class text,
  created_at timestamptz not null default now(),
  run_after timestamptz not null default now(),
  claimed_at timestamptz,
  updated_at timestamptz not null default now()
);

create index jobs_ready on jobs (run_after, seq) where status in ('queued', 'running');

-- Tech rule 8: codes, ids and field names only, never issue or comment text.
create table sync_log (
  id bigint generated always as identity primary key,
  job_id uuid references jobs (id),
  link_id uuid references links (id),
  step text not null check (step ~ '^[a-z][a-z0-9._-]{0,63}$'),
  result text not null check (result in ('ok', 'skipped', 'failed', 'conflict')),
  error_class text,
  conflict jsonb,
  at timestamptz not null default now()
);

create index sync_log_by_job on sync_log (job_id, id);
create index sync_log_by_link on sync_log (link_id, id);
