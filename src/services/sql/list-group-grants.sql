WITH input AS (
  SELECT
    CAST(:groupId AS TEXT) AS group_id,
    CAST(:workspaceId AS TEXT) AS workspace_id
)
SELECT
  gpg.project_id AS projectId,
  p.name AS projectName,
  p.key AS projectKey,
  gpg.role
FROM input
INNER JOIN user_groups g ON g.id = input.group_id AND g.workspace_id = input.workspace_id
INNER JOIN group_project_grants gpg ON gpg.group_id = g.id
INNER JOIN projects p ON p.id = gpg.project_id AND p.workspace_id = input.workspace_id
ORDER BY p.name ASC
