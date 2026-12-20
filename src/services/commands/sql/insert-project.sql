INSERT INTO projects (
  id,
  workspace_id,
  name,
  key,
  slug,
  description,
  agent_wip_limit,
  created_at,
  updated_at
)
VALUES (
  :id,
  :workspaceId,
  :name,
  :key,
  :slug,
  :description,
  :agentWipLimit,
  :createdAt,
  :updatedAt
);
