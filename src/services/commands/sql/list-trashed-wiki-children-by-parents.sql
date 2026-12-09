SELECT id
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND trash_batch_id = :trashBatchId
  AND parent_id IN (SELECT value FROM json_each(:parentIdsJson));
