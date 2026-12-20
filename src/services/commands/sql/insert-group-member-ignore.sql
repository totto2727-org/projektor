INSERT OR IGNORE INTO user_group_members (group_id, user_id, added_by, added_at)
VALUES (:groupId, :userId, :addedBy, :addedAt);
