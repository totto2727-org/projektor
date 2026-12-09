WITH input AS (
  SELECT CAST(:idOrSlug AS TEXT) AS target
)
SELECT
  p.id,
  p.slug,
  p.title,
  p.content,
  p.project_id AS projectId,
  p.parent_id AS parentId,
  p.is_template AS isTemplate,
  p.version
FROM wiki_pages p
CROSS JOIN input
WHERE (p.id = input.target OR p.slug = input.target)
  AND p.workspace_id = :workspaceId
  AND p.deleted_at IS NULL
ORDER BY CASE WHEN p.id = input.target THEN 0 ELSE 1 END
LIMIT 1;
