SELECT
  u.id AS userId,
  u.email,
  u.name,
  ugm.added_at AS addedAt,
  ugm.added_by AS addedBy
FROM user_group_members ugm
INNER JOIN users u ON u.id = ugm.user_id
INNER JOIN user_groups g ON g.id = ugm.group_id
WHERE g.id = :groupId AND g.workspace_id = :workspaceId
ORDER BY ugm.added_at ASC
