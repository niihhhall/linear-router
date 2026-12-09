-- Client dashboards in Notion (Markeye to Notion only). Mapping rows per link:
-- `notion_dashboard` (hub project id to the dashboard page id) and `notion_issue` (hub issue id to
-- its card page id in the work board database).
alter table entity_map drop constraint entity_map_entity_check;
alter table entity_map add constraint entity_map_entity_check
  check (entity in ('issue', 'comment', 'milestone', 'label', 'state', 'document', 'cycle', 'project',
    'project_update', 'notion_dashboard', 'notion_issue'));
