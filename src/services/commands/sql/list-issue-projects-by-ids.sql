SELECT
  id,
  project_id AS projectId
FROM issues
WHERE workspace_id = :workspaceId
  AND id IN (SELECT value FROM json_each(:issueIdsJson));
