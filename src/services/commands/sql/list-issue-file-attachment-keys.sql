SELECT r2_key AS r2Key
FROM attachments
WHERE workspace_id = :workspaceId
  AND entity_type = 'issue'
  AND entity_id = :id
  AND kind = 'file';
