SELECT
  id,
  parent_id AS parentId
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND id IN (SELECT value FROM json_each(:pageIdsJson));
