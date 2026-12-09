INSERT OR IGNORE INTO task_statuses (
  id,
  workspace_id,
  key,
  name,
  category,
  position,
  is_default,
  is_review_step
)
VALUES (
  :id,
  :workspaceId,
  :key,
  :name,
  :category,
  :position,
  :isDefault,
  :isReviewStep
);
