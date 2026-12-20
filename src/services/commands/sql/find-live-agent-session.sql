SELECT id
FROM agent_sessions
WHERE id = :agentSessionId
  AND workspace_id = :workspaceId
  AND status = 'active'
  AND last_heartbeat_at > :cutoff
LIMIT 1;
