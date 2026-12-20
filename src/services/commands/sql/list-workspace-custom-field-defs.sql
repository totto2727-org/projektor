SELECT
  id,
  workspace_id AS workspaceId,
  project_id AS projectId,
  key,
  label,
  type,
  options,
  created_at AS createdAt
FROM custom_field_definitions
WHERE workspace_id = :workspaceId;
