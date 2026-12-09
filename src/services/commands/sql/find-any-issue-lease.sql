SELECT il.id
FROM issue_leases il
INNER JOIN agent_sessions s ON il.agent_session_id = s.id
WHERE il.workspace_id = :workspaceId
  AND il.issue_id = :issueId
LIMIT 1;
