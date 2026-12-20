SELECT key
FROM task_types
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
