SELECT r.id
FROM wiki_revisions r
WHERE r.page_id = :pageId
  AND EXISTS (
    SELECT 1 FROM wiki_pages wp
    WHERE wp.id = r.page_id AND wp.workspace_id = :workspaceId
  )
ORDER BY r.created_at DESC, r.rowid DESC
LIMIT 1
