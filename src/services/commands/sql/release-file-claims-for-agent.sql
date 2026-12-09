UPDATE issue_file_claims
SET release_reason = 'agent_ended', released_at = :releasedAt
WHERE workspace_id = :workspaceId
  AND agent_id = :agentId
  AND released_at IS NULL;
