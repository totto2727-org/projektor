UPDATE wiki_pages
SET parent_id = :targetParentId, version = version + 1
WHERE deleted_at IS NULL
  AND parent_id IN (SELECT value FROM json_each(:parentIdsJson));
