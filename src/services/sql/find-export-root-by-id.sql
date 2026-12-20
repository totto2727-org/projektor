SELECT id, slug, title, content, project_id AS projectId
FROM wiki_pages
WHERE workspace_id = :workspaceId AND id = :id AND deleted_at IS NULL
LIMIT 1
