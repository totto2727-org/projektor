SELECT
  c.path,
  c.rejected_issue_id AS rejectedIssueId
FROM claim_conflicts c
INNER JOIN issues i ON c.rejected_issue_id = i.id
WHERE c.workspace_id = :workspaceId
  AND i.project_id = :projectId
  AND c.occurred_at >= :windowSince
  AND c.occurred_at <= :windowUntil
