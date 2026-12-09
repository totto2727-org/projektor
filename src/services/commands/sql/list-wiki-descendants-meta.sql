SELECT
  id,
  slug,
  title,
  is_template AS isTemplate
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND id IN (SELECT value FROM json_each(:pageIdsJson));
