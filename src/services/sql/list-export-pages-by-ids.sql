SELECT id, slug, title, content
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND deleted_at IS NULL
  AND id IN (SELECT value FROM json_each(:idsJson))
