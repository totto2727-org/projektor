SELECT
  id,
  workspace_id AS workspaceId,
  scope,
  agent_id AS agentId,
  body,
  created_at AS createdAt
FROM agent_messages
WHERE workspace_id = :workspaceId
  AND scope = :scope
ORDER BY created_at ASC, id ASC
LIMIT :limit;
