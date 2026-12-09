UPDATE wiki_pages
SET
  deleted_at = NULL,
  trash_batch_id = NULL,
  updated_at = :updatedAt,
  updated_by_id = :updatedById,
  version = version + 1
WHERE id IN (SELECT value FROM json_each(:pageIdsJson));
