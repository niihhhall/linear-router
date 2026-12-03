-- Phase 4 (T16 catch-up, R20): per link and side, the newest `updatedAt` the catch-up has seen.
-- The next run looks at issues changed after it (with a small overlap). Ids and times only.
create table cursors (
  link_id uuid not null references links (id),
  side text not null check (side in ('hub', 'client')),
  last_seen_updated_at timestamptz not null,
  primary key (link_id, side)
);
