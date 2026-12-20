INSERT INTO agent_messages (
  id,
  workspace_id,
  scope,
  agent_id,
  body,
  created_at
)
VALUES (
  :id,
  :workspaceId,
  :scope,
  :agentId,
  :body,
  :createdAt
);
