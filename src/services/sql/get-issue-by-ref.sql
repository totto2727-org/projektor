SELECT
  i.id,
  i.workspace_id,
  i.project_id,
  i.number,
  i.title,
  i.body,
  i.status,
  i.priority,
  i.assignee_id,
  i.labels,
  i.parent_id,
  i.type_id,
  i.status_id,
  ts.category AS status_category,
  i.sprint_id,
  i.created_by_id,
  i.author_kind,
  i.created_at,
  i.updated_at,
  i.completed_at,
  i.needs_audit,
  p.key AS project_key,
  p.name AS project_name,
  tt.key AS type_key,
  tt.name AS type_name,
  ts.key AS status_key,
  ts.name AS status_name
FROM issues i
LEFT JOIN projects p ON i.project_id = p.id
LEFT JOIN task_types tt ON i.type_id = tt.id
LEFT JOIN task_statuses ts ON i.status_id = ts.id
WHERE i.workspace_id = :workspaceId AND p.key = :projectKey AND i.number = :number
LIMIT 1
