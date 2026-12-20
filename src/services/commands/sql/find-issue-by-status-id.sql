SELECT id
FROM issues
WHERE status_id = :statusId
  AND workspace_id = :workspaceId
LIMIT 1;
