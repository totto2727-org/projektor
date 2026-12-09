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
WHERE workspace_id = :workspaceId AND project_id = :projectId
ORDER BY created_at ASC
