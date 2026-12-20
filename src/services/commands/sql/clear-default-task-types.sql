UPDATE task_types
SET is_default = 0
WHERE workspace_id = :workspaceId;
