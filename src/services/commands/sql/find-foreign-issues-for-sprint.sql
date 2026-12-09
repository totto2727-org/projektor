SELECT id
FROM issues
WHERE workspace_id = :workspaceId
  AND project_id <> :projectId
  AND id IN (SELECT value FROM json_each(:issueIdsJson))
LIMIT 1;
