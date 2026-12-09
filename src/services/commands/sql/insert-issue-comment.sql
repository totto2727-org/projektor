INSERT INTO issue_comments (
  id,
  issue_id,
  author_id,
  body,
  created_at,
  updated_at,
  author_kind
)
VALUES (
  :id,
  :issueId,
  :authorId,
  :body,
  :createdAt,
  :updatedAt,
  :authorKind
);
