SELECT
  id,
  parent_id AS parentId
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND deleted_at IS NOT NULL
  AND deleted_at <= :cutoff
ORDER BY deleted_at ASC
LIMIT :limit;
