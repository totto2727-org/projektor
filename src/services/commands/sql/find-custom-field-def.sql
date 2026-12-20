SELECT
  id,
  type
FROM custom_field_definitions
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
