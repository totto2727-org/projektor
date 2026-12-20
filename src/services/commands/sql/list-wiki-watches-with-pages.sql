SELECT
  w.id,
  w.page_id AS pageId,
  w.subtree,
  w.created_at AS createdAt,
  p.slug,
  p.title
FROM wiki_watchers w
INNER JOIN wiki_pages p ON p.id = w.page_id
WHERE w.workspace_id = :workspaceId
  AND w.user_id = :userId
  AND p.deleted_at IS NULL
ORDER BY w.created_at DESC;
