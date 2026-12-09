SELECT
  id,
  workspace_id AS workspaceId,
  issue_id AS issueId,
  token_id AS tokenId,
  name,
  status,
  started_at AS startedAt,
  last_heartbeat_at AS lastHeartbeatAt,
  ended_at AS endedAt
FROM agent_sessions
WHERE id = :id
LIMIT 1;
