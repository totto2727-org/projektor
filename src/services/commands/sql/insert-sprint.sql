INSERT INTO sprints (
  id,
  workspace_id,
  project_id,
  name,
  goal,
  status,
  start_date,
  end_date,
  created_at,
  updated_at
)
VALUES (
  :id,
  :workspaceId,
  :projectId,
  :name,
  :goal,
  :status,
  :startDate,
  :endDate,
  :createdAt,
  :updatedAt
);
