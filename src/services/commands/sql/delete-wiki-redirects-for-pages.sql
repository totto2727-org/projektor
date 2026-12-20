DELETE FROM wiki_redirects
WHERE workspace_id = :workspaceId
  AND page_id IN (SELECT value FROM json_each(:pageIdsJson));
