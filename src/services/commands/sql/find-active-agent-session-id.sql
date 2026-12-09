SELECT id
FROM agent_sessions
WHERE id = :id
  AND workspace_id = :workspaceId
  AND status = 'active'
LIMIT 1;
