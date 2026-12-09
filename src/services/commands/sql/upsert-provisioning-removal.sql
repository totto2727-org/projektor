INSERT INTO provisioning_removals (workspace_id, user_id, removed_at)
VALUES (:workspaceId, :userId, :removedAt)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET removed_at = excluded.removed_at;
