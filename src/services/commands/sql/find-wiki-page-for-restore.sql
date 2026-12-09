SELECT
  id,
  slug,
  title,
  project_id AS projectId,
  parent_id AS parentId,
  is_template AS isTemplate,
  deleted_at AS deletedAt,
  trash_batch_id AS trashBatchId
FROM wiki_pages
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
