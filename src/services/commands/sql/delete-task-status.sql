DELETE FROM task_statuses
WHERE id = :id
  AND workspace_id = :workspaceId;
