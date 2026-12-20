INSERT INTO issue_links (
  id,
  workspace_id,
  source_issue_id,
  target_issue_id,
  type,
  created_by_id,
  created_at
)
VALUES (
  :id,
  :workspaceId,
  :sourceIssueId,
  :targetIssueId,
  :type,
  :createdById,
  :createdAt
);
