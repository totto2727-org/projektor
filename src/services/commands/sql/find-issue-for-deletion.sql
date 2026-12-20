SELECT
  parent_id AS parentId,
  project_id AS projectId
FROM issues
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
