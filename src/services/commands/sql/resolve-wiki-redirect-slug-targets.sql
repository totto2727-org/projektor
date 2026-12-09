SELECT
  r.old_slug AS oldSlug,
  p.id,
  p.title
FROM wiki_redirects r
INNER JOIN wiki_pages p ON p.id = r.page_id
WHERE r.workspace_id = :redirectWorkspaceId
  AND p.workspace_id = :pageWorkspaceId
  AND p.deleted_at IS NULL
  AND r.old_slug IN (SELECT value FROM json_each(:slugsJson));
