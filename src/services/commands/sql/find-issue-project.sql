SELECT project_id AS projectId
FROM issues
WHERE id = :issueId AND workspace_id = :workspaceId
LIMIT 1
