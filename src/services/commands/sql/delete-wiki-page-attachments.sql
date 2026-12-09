DELETE FROM attachments
WHERE workspace_id = :workspaceId
  AND entity_type = 'wiki_page'
  AND entity_id IN (SELECT value FROM json_each(:pageIdsJson));
