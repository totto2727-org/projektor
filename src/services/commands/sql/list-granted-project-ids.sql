WITH input AS (
  SELECT
    CAST(:userId AS TEXT) AS user_id,
    CAST(:workspaceId AS TEXT) AS workspace_id
)
SELECT DISTINCT gpg.project_id AS id
FROM input
INNER JOIN user_group_members ugm ON ugm.user_id = input.user_id
INNER JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
INNER JOIN user_groups ug ON ug.id = gpg.group_id AND ug.workspace_id = input.workspace_id
INNER JOIN projects p ON p.id = gpg.project_id AND p.workspace_id = input.workspace_id
