SELECT
  id,
  key,
  category,
  is_review_step AS isReviewStep
FROM task_statuses
WHERE workspace_id = :workspaceId
  AND key = :key
LIMIT 1;
