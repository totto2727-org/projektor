WITH input AS (
  SELECT CAST(:workspaceId AS TEXT) AS workspace_id
)
SELECT
  wm.user_id AS userId,
  g.id AS groupId,
  g.name AS groupName
FROM input
INNER JOIN workspace_members wm ON wm.workspace_id = input.workspace_id
LEFT JOIN user_group_members ugm ON ugm.user_id = wm.user_id
LEFT JOIN user_groups g ON g.id = ugm.group_id AND g.workspace_id = input.workspace_id
