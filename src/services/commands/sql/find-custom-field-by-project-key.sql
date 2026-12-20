SELECT id
FROM custom_field_definitions
WHERE workspace_id = :workspaceId
  AND project_id = :projectId
  AND key = :key
LIMIT 1;
