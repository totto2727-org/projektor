SELECT id
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND slug = :slug
  AND deleted_at IS NULL
LIMIT 1;
