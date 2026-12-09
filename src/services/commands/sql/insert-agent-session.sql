INSERT INTO agent_sessions (
  id,
  workspace_id,
  issue_id,
  token_id,
  auth_method,
  credential_id,
  name,
  status,
  started_at,
  last_heartbeat_at
)
VALUES (
  :id,
  :workspaceId,
  :issueId,
  :tokenId,
  :authMethod,
  :credentialId,
  :name,
  'active',
  :startedAt,
  :lastHeartbeatAt
)
RETURNING
  id,
  workspace_id AS workspaceId,
  issue_id AS issueId,
  token_id AS tokenId,
  name,
  status,
  started_at AS startedAt,
  last_heartbeat_at AS lastHeartbeatAt,
  ended_at AS endedAt;
