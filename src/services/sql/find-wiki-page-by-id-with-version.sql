SELECT
  id,
  slug,
  title,
  parent_id,
  project_id,
  updated_at,
  type,
  tags,
  status,
  verified_at,
  verified_by,
  owners,
  verify_interval,
  is_template,
  content,
  version
FROM wiki_pages
WHERE id = :pageId AND workspace_id = :workspaceId AND deleted_at IS NULL
LIMIT 1
