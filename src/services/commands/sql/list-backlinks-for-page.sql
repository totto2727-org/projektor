SELECT
  wl.id AS linkId,
  wl.target_title AS targetTitle,
  wp.id AS pageId,
  wp.slug,
  wp.title,
  wp.content,
  wp.project_id AS projectId
FROM wiki_links wl
INNER JOIN wiki_pages wp ON wp.id = wl.source_page_id
WHERE wl.workspace_id = :workspaceId
  AND wl.target_page_id = :pageId
  AND wp.deleted_at IS NULL
