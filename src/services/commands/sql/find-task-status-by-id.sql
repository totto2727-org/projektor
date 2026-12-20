SELECT
  id,
  key,
  category,
  is_default AS isDefault,
  is_review_step AS isReviewStep
FROM task_statuses
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
