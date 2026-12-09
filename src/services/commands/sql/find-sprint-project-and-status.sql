SELECT
  id,
  project_id AS projectId,
  status
FROM sprints
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
