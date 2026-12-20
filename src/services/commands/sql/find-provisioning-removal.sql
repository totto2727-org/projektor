SELECT workspace_id AS workspaceId
FROM provisioning_removals
WHERE workspace_id = :workspaceId
  AND user_id = :userId
LIMIT 1;
