UPDATE wiki_pages
SET deleted_at = :deletedAt, trash_batch_id = :trashBatchId, version = version + 1
WHERE id = :id;
