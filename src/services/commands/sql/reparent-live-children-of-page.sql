UPDATE wiki_pages
SET parent_id = :parentId, version = version + 1
WHERE parent_id = :oldParentId
  AND deleted_at IS NULL;
