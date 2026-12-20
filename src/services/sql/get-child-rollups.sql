SELECT
  parent_id,
  status,
  COUNT(*) AS count
FROM issues
WHERE workspace_id = :workspaceId
  AND parent_id IN (SELECT value FROM json_each(:parentIdsJson))
GROUP BY parent_id, status
