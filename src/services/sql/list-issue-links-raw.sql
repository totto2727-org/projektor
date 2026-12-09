WITH input AS (
  SELECT
    CAST(:workspaceId AS TEXT) AS workspace_id,
    CAST(:issueId AS TEXT) AS issue_id
)
SELECT
  il.id,
  il.workspace_id AS workspaceId,
  il.source_issue_id AS sourceIssueId,
  il.target_issue_id AS targetIssueId,
  il.type,
  il.created_by_id AS createdById,
  il.created_at AS createdAt
FROM input
INNER JOIN issue_links il ON il.workspace_id = input.workspace_id
WHERE il.source_issue_id = input.issue_id OR il.target_issue_id = input.issue_id
ORDER BY il.created_at ASC
