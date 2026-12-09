SELECT tags
FROM wiki_pages
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
