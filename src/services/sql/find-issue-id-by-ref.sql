SELECT i.id
FROM issues i
INNER JOIN projects p ON i.project_id = p.id
WHERE i.workspace_id = :workspaceId AND p.key = :projectKey AND i.number = :number
LIMIT 1
