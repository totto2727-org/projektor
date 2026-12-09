SELECT
  u.id,
  u.email,
  u.name,
  u.avatar_url AS avatarUrl,
  wm.role,
  wm.joined_at AS joinedAt
FROM workspace_members wm
INNER JOIN users u ON u.id = wm.user_id
WHERE wm.workspace_id = :workspaceId
ORDER BY wm.joined_at ASC
