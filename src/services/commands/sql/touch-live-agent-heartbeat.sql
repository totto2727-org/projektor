UPDATE agent_sessions
SET last_heartbeat_at = :now
WHERE id = :agentId
  AND workspace_id = :workspaceId
  AND status = 'active'
  AND last_heartbeat_at > :cutoff;
