SELECT COUNT(*) AS count
FROM custom_field_definitions
WHERE workspace_id = :workspaceId;
