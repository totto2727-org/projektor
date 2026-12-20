SELECT
  p.id,
  p.slug,
  p.title,
  p.content,
  p.project_id AS projectId,
  p.parent_id AS parentId,
  p.is_template AS isTemplate,
  p.version
FROM wiki_redirects r
INNER JOIN wiki_pages p ON p.id = r.page_id
WHERE r.workspace_id = :redirectWorkspaceId
  AND r.old_slug = :oldSlug
  AND p.workspace_id = :pageWorkspaceId
  AND p.deleted_at IS NULL
LIMIT 1;
