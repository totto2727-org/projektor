SELECT id
FROM user_groups
WHERE workspace_id = :workspaceId
  AND name = :name
LIMIT 1;
