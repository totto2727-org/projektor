DELETE FROM attachments
WHERE workspace_id = :workspaceId
  AND linked_wiki_page_id IN (SELECT value FROM json_each(:pageIdsJson));
