SELECT
  id,
  source_issue_id AS sourceIssueId,
  target_issue_id AS targetIssueId
FROM issue_links
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
