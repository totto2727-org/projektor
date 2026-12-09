INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
VALUES (:workspaceId, :userId, :role, :joinedAt)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role;
