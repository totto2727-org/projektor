SELECT id, slug, title, content, project_id AS projectId
FROM wiki_pages
WHERE workspace_id = :workspaceId AND slug = :slug AND deleted_at IS NULL
LIMIT 1
