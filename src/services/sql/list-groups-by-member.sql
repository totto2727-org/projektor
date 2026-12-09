SELECT
  g.id,
  g.name,
  g.description,
  g.created_at AS createdAt,
  (SELECT COUNT(*) FROM user_group_members m WHERE m.group_id = g.id) AS memberCount,
  (SELECT COUNT(*) FROM group_project_grants gpg WHERE gpg.group_id = g.id) AS grantCount
FROM user_groups g
INNER JOIN user_group_members ugm ON ugm.group_id = g.id
WHERE g.workspace_id = :workspaceId AND ugm.user_id = :memberUserId
ORDER BY g.name ASC
