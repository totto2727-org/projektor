SELECT id
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND deleted_at IS NULL
  AND parent_id IN (SELECT value FROM json_each(:parentIdsJson));
