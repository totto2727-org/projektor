SELECT id
FROM issue_links
WHERE workspace_id = :workspaceId
  AND source_issue_id = :sourceIssueId
  AND target_issue_id = :targetIssueId
  AND type = :type
LIMIT 1;
