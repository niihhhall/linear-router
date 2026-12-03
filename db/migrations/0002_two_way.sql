-- T11 two way sync: the last synced field values of both sides for one mapping (the baseline of
-- the per field conflict rule, R14). Field values of shared items only; internal items are never
-- mapped. Null for mappings written before T11. Lookups by client id and client project already
-- have indexes from 0001 (entity_map_one_hub_item_per_client_item, links_one_live_per_client_project).
alter table entity_map add column last_fields jsonb;
