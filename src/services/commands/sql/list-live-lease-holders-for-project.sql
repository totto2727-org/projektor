SELECT il.issue_id AS issueId
FROM issue_leases il
INNER JOIN issues i ON il.issue_id = i.id
INNER JOIN agent_sessions s ON il.agent_session_id = s.id
WHERE il.workspace_id = :workspaceId
  AND il.released_at IS NULL
  AND i.project_id = :projectId
  AND s.status = 'active'
  AND s.last_heartbeat_at > :cutoff;
