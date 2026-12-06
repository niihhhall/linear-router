-- Project updates (the posts on a project's Activity tab) are copied hub to client, so their
-- mapping rows use entity `project_update` (hub update id to client update id).
alter table entity_map drop constraint entity_map_entity_check;
alter table entity_map add constraint entity_map_entity_check
  check (entity in ('issue', 'comment', 'milestone', 'label', 'state', 'document', 'cycle', 'project', 'project_update'));
