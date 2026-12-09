SELECT
  id,
  workspace_id,
  key,
  name,
  color,
  icon,
  position,
  is_default
FROM task_types
WHERE workspace_id = :workspaceId
ORDER BY position ASC, name ASC
