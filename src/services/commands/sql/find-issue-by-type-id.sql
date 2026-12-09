SELECT id
FROM issues
WHERE type_id = :typeId
  AND workspace_id = :workspaceId
LIMIT 1;
