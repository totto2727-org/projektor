SELECT id
FROM projects
WHERE id = :projectId AND workspace_id = :workspaceId
LIMIT 1
