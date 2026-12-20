SELECT
  entity_id AS entityId,
  filename,
  r2_key AS r2Key,
  size
FROM attachments
WHERE workspace_id = :workspaceId
  AND entity_type = 'wiki_page'
  AND kind = 'file'
  AND entity_id IN (SELECT value FROM json_each(:pageIdsJson))
