SELECT
  r.id,
  r.title,
  r.summary,
  r.author_id,
  r.created_at,
  u.name AS author_name
FROM wiki_revisions r
LEFT JOIN users u ON r.author_id = u.id
WHERE r.page_id = :pageId
  AND EXISTS (
    SELECT 1 FROM wiki_pages wp
    WHERE wp.id = r.page_id AND wp.workspace_id = :workspaceId
  )
ORDER BY r.created_at DESC, r.rowid DESC
