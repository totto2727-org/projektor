UPDATE issues
SET sprint_id = NULL
WHERE sprint_id = :sprintId
  AND workspace_id = :workspaceId;
