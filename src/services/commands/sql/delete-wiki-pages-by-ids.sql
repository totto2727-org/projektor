DELETE FROM wiki_pages
WHERE id IN (SELECT value FROM json_each(:pageIdsJson));
