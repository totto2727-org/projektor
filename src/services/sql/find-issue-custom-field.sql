SELECT id, type
FROM custom_field_definitions
WHERE workspace_id = :workspaceId AND key = :key
LIMIT 1
