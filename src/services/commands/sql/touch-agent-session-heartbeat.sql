UPDATE agent_sessions
SET last_heartbeat_at = :now
WHERE id = :id
  AND workspace_id = :workspaceId;
