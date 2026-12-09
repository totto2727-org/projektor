SELECT
  id,
  workspace_id AS workspaceId,
  project_id AS projectId,
  name,
  goal,
  status,
  start_date AS startDate,
  end_date AS endDate,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM sprints
WHERE id = :id AND workspace_id = :workspaceId
LIMIT 1
