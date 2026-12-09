SELECT
  w.id,
  w.slug,
  wm.role
FROM workspaces w
LEFT JOIN workspace_members wm
  ON wm.workspace_id = w.id
  AND wm.user_id = :userId;
