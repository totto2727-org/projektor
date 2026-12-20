SELECT
  workspace_id AS workspaceId,
  user_id AS userId,
  role,
  joined_at AS joinedAt
FROM workspace_members
WHERE workspace_id = :workspaceId AND user_id = :userId
LIMIT 1
