UPDATE issues
SET sprint_id = :sprintId, updated_at = :updatedAt
WHERE workspace_id = :workspaceId
  AND id IN (SELECT value FROM json_each(:issueIdsJson));
