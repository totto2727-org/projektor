SELECT
  id,
  workspace_id,
  key,
  name,
  category,
  color,
  position,
  is_default,
  is_review_step
FROM task_statuses
WHERE workspace_id = :workspaceId
ORDER BY position ASC, name ASC
