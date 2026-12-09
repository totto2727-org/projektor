SELECT
  c.path,
  c.issue_id AS issueId
FROM issue_file_claims c
INNER JOIN issues i ON c.issue_id = i.id
WHERE c.workspace_id = :workspaceId
  AND i.project_id = :projectId
  AND c.claimed_at >= :windowSince
  AND c.claimed_at <= :windowUntil
