SELECT
  w.id,
  w.name,
  w.slug,
  w.created_at AS createdAt,
  wm.role
FROM workspaces w
INNER JOIN workspace_members wm ON wm.workspace_id = w.id
WHERE wm.user_id = :userId
ORDER BY w.name ASC
