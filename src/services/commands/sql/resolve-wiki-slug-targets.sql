SELECT
  id,
  title,
  slug
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND deleted_at IS NULL
  AND slug IN (SELECT value FROM json_each(:slugsJson));
