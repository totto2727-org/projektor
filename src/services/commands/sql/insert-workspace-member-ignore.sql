INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at)
VALUES (:workspaceId, :userId, :role, :joinedAt);
