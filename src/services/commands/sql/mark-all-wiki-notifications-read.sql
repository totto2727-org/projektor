UPDATE wiki_notifications
SET read_at = :readAt
WHERE workspace_id = :workspaceId
  AND user_id = :userId;
