INSERT INTO task_statuses (
  id,
  workspace_id,
  key,
  name,
  category,
  color,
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
  :color,
  :position,
  :isDefault,
  :isReviewStep
);
