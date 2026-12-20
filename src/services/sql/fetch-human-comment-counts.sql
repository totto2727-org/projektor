SELECT
  c.issue_id AS issueId,
  COUNT(*) AS n
FROM issues i
INNER JOIN issue_comments c ON c.issue_id = i.id
WHERE i.workspace_id = :workspaceId
  AND i.project_id = :projectId
  AND i.done_at IS NOT NULL
  AND i.done_at >= :since
  AND i.done_at <= :until
  AND c.author_kind = 'human'
GROUP BY c.issue_id
