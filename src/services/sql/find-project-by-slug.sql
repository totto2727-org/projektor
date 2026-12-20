SELECT
  id,
  workspace_id AS workspaceId,
  name,
  key,
  slug,
  description,
  archived_at AS archivedAt,
  agent_wip_limit AS agentWipLimit,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM projects
WHERE slug = :slug AND workspace_id = :workspaceId
LIMIT 1
