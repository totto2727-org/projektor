DELETE FROM wiki_watchers
WHERE workspace_id = :workspaceId
  AND user_id = :userId
  AND page_id = :pageId;
