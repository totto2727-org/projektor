DELETE FROM wiki_drafts
WHERE workspace_id = :workspaceId
  AND page_id IN (SELECT value FROM json_each(:pageIdsJson));
