SELECT user_id AS userId
FROM wiki_watchers
WHERE workspace_id = :workspaceId
  AND page_id IN (SELECT value FROM json_each(:ancestorIdsJson))
  AND (page_id = :pageId OR subtree = 1);
