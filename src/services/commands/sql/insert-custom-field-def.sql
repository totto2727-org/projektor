INSERT INTO custom_field_definitions (
  id,
  workspace_id,
  project_id,
  key,
  label,
  type,
  options,
  created_at
)
VALUES (
  :id,
  :workspaceId,
  :projectId,
  :key,
  :label,
  :type,
  :options,
  :createdAt
);
