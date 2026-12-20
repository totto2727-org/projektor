SELECT
  title,
  content,
  base_revision_id AS baseRevisionId,
  updated_at AS updatedAt
FROM wiki_drafts
WHERE workspace_id = :workspaceId AND page_id = :pageId AND user_id = :userId
LIMIT 1
