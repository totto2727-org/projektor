SELECT
  id,
  project_id AS projectId
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND id IN (SELECT value FROM json_each(:pageIdsJson));
