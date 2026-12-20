UPDATE agent_sessions
SET ended_at = :endedAt, status = 'ended'
WHERE id = :id
  AND workspace_id = :workspaceId;
