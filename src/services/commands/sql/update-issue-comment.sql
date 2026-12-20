UPDATE issue_comments
SET body = :body, updated_at = :updatedAt
WHERE id = :commentId;
