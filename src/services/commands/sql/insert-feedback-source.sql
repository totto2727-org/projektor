INSERT INTO feedback_sources (
  id,
  token_hash,
  workspace_id,
  project_id,
  name,
  description,
  is_active,
  allowed_origins,
  created_by,
  created_at
)
VALUES (
  :id,
  :tokenHash,
  :workspaceId,
  :projectId,
  :name,
  :description,
  :isActive,
  :allowedOrigins,
  :createdBy,
  :createdAt
);
