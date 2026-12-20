SELECT
  c.id,
  c.workspace_id AS workspaceId,
  c.issue_id AS issueId,
  c.agent_id AS agentId,
  c.path,
  c.claimed_at AS claimedAt,
  i.project_id AS projectId
FROM issue_file_claims c
INNER JOIN issues i ON c.issue_id = i.id
WHERE c.workspace_id = :workspaceId
  AND c.released_at IS NULL
  AND c.issue_id = :issueId
  AND c.path IN (SELECT value FROM json_each(:pathsJson));
