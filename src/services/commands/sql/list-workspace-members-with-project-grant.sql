SELECT
  wm.user_id AS userId,
  wm.role,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM user_group_members ugm
      INNER JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
      WHERE ugm.user_id = wm.user_id AND gpg.project_id = :projectId
    ) THEN 1
    ELSE 0
  END AS hasGrant
FROM workspace_members wm
WHERE wm.workspace_id = :workspaceId
  AND wm.user_id IN (SELECT value FROM json_each(:userIdsJson))
