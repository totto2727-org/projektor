SELECT id
FROM task_types
WHERE workspace_id = :workspaceId AND key = 'bug'
LIMIT 1
