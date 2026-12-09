SELECT
  status,
  last_heartbeat_at AS heartbeat
FROM agent_sessions
WHERE id = :agentId
  AND workspace_id = :workspaceId
LIMIT 1;
