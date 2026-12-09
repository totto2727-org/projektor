SELECT
  id,
  workspace_id AS workspaceId,
  name,
  description,
  created_at AS createdAt
FROM user_groups
WHERE id = :groupId
  AND workspace_id = :workspaceId
LIMIT 1;
