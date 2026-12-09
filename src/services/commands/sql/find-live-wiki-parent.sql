SELECT
  id,
  project_id AS projectId
FROM wiki_pages
WHERE id = :id
  AND workspace_id = :workspaceId
  AND deleted_at IS NULL
LIMIT 1;
