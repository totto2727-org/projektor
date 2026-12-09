SELECT
  user_id AS userId,
  role
FROM workspace_members
WHERE workspace_id = :workspaceId
  AND user_id IN (SELECT value FROM json_each(:userIdsJson))
