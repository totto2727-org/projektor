UPDATE issue_leases
SET release_reason = 'agent_ended', released_at = :releasedAt
WHERE workspace_id = :workspaceId
  AND agent_session_id = :agentSessionId
  AND released_at IS NULL;
