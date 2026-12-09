SELECT
  page_id AS pageId,
  subtree
FROM wiki_watchers
WHERE workspace_id = :workspaceId
  AND user_id = :userId;
