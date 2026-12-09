SELECT
  id,
  author_id AS authorId
FROM issue_comments
WHERE id = :commentId
  AND issue_id = :issueId
LIMIT 1;
