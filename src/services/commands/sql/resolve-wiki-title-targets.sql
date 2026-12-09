SELECT
  id,
  title,
  title_fold AS titleFold,
  created_at AS createdAt
FROM wiki_pages
WHERE workspace_id = :workspaceId
  AND deleted_at IS NULL
  AND (
    title_fold IN (SELECT value FROM json_each(:foldedTitlesJson))
    OR title_fold IS NULL
  );
