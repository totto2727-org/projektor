SELECT
  il.id,
  il.agent_session_id AS agentSessionId,
  s.status AS sessionStatus,
  s.last_heartbeat_at AS sessionHeartbeat
FROM issue_leases il
INNER JOIN agent_sessions s ON il.agent_session_id = s.id
WHERE il.workspace_id = :workspaceId
  AND il.issue_id = :issueId
  AND il.released_at IS NULL
LIMIT 1;
