SELECT slug
FROM workspaces
WHERE id = :workspaceId
LIMIT 1;
