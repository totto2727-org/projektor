DELETE FROM provisioning_removals
WHERE workspace_id = :workspaceId
  AND user_id = :userId;
