SELECT id
FROM task_types
WHERE workspace_id = :workspaceId
  AND is_default = 1
LIMIT 1;
