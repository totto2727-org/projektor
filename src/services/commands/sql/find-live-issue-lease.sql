SELECT il.id
FROM issue_leases il
INNER JOIN agent_sessions s ON il.agent_session_id = s.id
WHERE il.workspace_id = :workspaceId
  AND il.issue_id = :issueId
  AND il.released_at IS NULL
  AND s.status = 'active'
  AND s.last_heartbeat_at > :cutoff
LIMIT 1;
