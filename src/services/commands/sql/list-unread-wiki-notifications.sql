SELECT
  id,
  page_id AS pageId,
  page_slug AS slug,
  page_title AS title,
  action,
  actor_id AS actorId,
  summary,
  created_at AS createdAt,
  read_at AS readAt
FROM wiki_notifications
WHERE workspace_id = :workspaceId
  AND user_id = :userId
  AND read_at IS NULL
ORDER BY created_at DESC
LIMIT :limit
OFFSET :offset;
