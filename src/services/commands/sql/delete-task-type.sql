DELETE FROM task_types
WHERE id = :id
  AND workspace_id = :workspaceId;
