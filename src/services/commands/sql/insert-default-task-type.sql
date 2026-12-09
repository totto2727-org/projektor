INSERT OR IGNORE INTO task_types (id, workspace_id, key, name, position, is_default)
VALUES (:id, :workspaceId, :key, :name, :position, :isDefault);
