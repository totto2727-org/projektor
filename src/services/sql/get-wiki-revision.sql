SELECT
  r.id,
  r.title,
  r.summary,
  r.author_id,
  r.created_at,
  r.content
FROM wiki_revisions r
WHERE r.page_id = :pageId
  AND r.id = :revisionId
  AND EXISTS (
    SELECT 1 FROM wiki_pages wp
    WHERE wp.id = r.page_id AND wp.workspace_id = :workspaceId
  )
LIMIT 1
