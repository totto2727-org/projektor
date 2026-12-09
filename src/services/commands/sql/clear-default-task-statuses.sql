UPDATE task_statuses
SET is_default = 0
WHERE workspace_id = :workspaceId;
