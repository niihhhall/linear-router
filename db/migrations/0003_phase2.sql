-- Phase 2 (T12, T22, T23): project details get their own mapping row (entity `project`, hub
-- project id to client project id), so their two way snapshot lives in `last_fields` like issues.
alter table entity_map drop constraint entity_map_entity_check;
alter table entity_map add constraint entity_map_entity_check
  check (entity in ('issue', 'comment', 'milestone', 'label', 'state', 'document', 'cycle', 'project'));
