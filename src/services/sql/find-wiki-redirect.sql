SELECT page_id AS pageId
FROM wiki_redirects
WHERE workspace_id = :workspaceId AND old_slug = :oldSlug
LIMIT 1
