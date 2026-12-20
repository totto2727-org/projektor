INSERT INTO wiki_watchers (id, workspace_id, user_id, page_id, subtree, created_at)
VALUES (:id, :workspaceId, :userId, :pageId, :subtree, :createdAt)
ON CONFLICT (workspace_id, user_id, page_id) DO UPDATE SET subtree = excluded.subtree;
