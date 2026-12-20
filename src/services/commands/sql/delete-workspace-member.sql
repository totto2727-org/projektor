DELETE FROM workspace_members
WHERE workspace_id = :workspaceId
  AND user_id = :userId;
