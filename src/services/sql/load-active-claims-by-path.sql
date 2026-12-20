SELECT
  c.id,
  c.workspace_id AS workspaceId,
  c.issue_id AS issueId,
  c.agent_id AS agentId,
  c.path,
  c.claimed_at AS claimedAt,
  s.status AS sessionStatus,
  s.last_heartbeat_at AS sessionHeartbeat
FROM issue_file_claims c
LEFT JOIN agent_sessions s ON c.agent_id = s.id
WHERE c.workspace_id = :workspaceId
  AND c.released_at IS NULL
  AND c.path IN (SELECT value FROM json_each(:pathsJson))
