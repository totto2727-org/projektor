INSERT INTO feedback (
  id,
  source_id,
  workspace_id,
  project_id,
  rating,
  rating_scale,
  body,
  submitter_label,
  source_url,
  app_version,
  status,
  created_at
)
VALUES (
  :id,
  :sourceId,
  :workspaceId,
  :projectId,
  :rating,
  :ratingScale,
  :body,
  :submitterLabel,
  :sourceUrl,
  :appVersion,
  :status,
  :createdAt
);
