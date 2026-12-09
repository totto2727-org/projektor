SELECT
  id,
  agent_session_id AS agentSessionId
FROM issue_leases
WHERE workspace_id = :workspaceId
  AND issue_id = :issueId
  AND agent_session_id = :agentId
  AND released_at IS NULL
LIMIT 1;
