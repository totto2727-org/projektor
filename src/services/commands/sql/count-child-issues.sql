SELECT COUNT(*) AS count
FROM issues
WHERE parent_id = :parentId
  AND workspace_id = :workspaceId;
