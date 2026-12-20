SELECT
  id,
  workspace_id AS workspaceId,
  scope,
  agent_id AS agentId,
  body,
  created_at AS createdAt
FROM agent_messages
WHERE id = :id
LIMIT 1;
