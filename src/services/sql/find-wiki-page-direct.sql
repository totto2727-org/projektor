WITH input AS (
  SELECT
    CAST(:workspaceId AS TEXT) AS workspace_id,
    CAST(:idOrSlug AS TEXT) AS id_or_slug
)
SELECT
  w.id,
  w.slug,
  w.title,
  w.parent_id,
  w.project_id,
  w.updated_at,
  w.type,
  w.tags,
  w.status,
  w.verified_at,
  w.verified_by,
  w.owners,
  w.verify_interval,
  w.is_template,
  w.content
FROM input
INNER JOIN wiki_pages w ON w.workspace_id = input.workspace_id
WHERE (w.id = input.id_or_slug OR w.slug = input.id_or_slug)
  AND w.deleted_at IS NULL
ORDER BY CASE WHEN w.id = input.id_or_slug THEN 0 ELSE 1 END
LIMIT 1
