SELECT
  id,
  workspace_id AS workspaceId,
  issue_id AS issueId,
  agent_session_id AS agentSessionId,
  claimed_at AS claimedAt,
  released_at AS releasedAt,
  release_reason AS releaseReason
FROM issue_leases
WHERE id = :id
LIMIT 1;
