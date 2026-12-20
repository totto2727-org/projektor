SELECT id
FROM projects
WHERE key = :key AND workspace_id = :workspaceId
LIMIT 1
