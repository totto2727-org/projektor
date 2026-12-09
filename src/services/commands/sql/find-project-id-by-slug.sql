SELECT id
FROM projects
WHERE workspace_id = :workspaceId
  AND slug = :slug
LIMIT 1;
