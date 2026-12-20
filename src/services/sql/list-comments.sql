SELECT
  c.id,
  c.body,
  c.created_at,
  c.updated_at,
  u.id AS author_id,
  u.name AS author_name,
  u.email AS author_email
FROM issue_comments c
INNER JOIN users u ON c.author_id = u.id
INNER JOIN issues i ON c.issue_id = i.id
WHERE c.issue_id = :issueId AND i.workspace_id = :workspaceId
ORDER BY c.created_at ASC
