SELECT id
FROM task_statuses
WHERE workspace_id = :workspaceId
  AND key = :key
LIMIT 1;
