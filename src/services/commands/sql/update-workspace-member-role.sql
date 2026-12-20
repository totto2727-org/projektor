UPDATE workspace_members
SET role = :role
WHERE workspace_id = :workspaceId
  AND user_id = :userId;
