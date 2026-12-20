SELECT COUNT(*) AS count
FROM projects
WHERE workspace_id = :workspaceId;
