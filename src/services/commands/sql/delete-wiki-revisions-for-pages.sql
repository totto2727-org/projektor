DELETE FROM wiki_revisions
WHERE page_id IN (SELECT value FROM json_each(:pageIdsJson));
