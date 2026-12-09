SELECT user_id AS userId
FROM workspace_members
WHERE workspace_id = :workspaceId AND user_id = :userId
LIMIT 1
