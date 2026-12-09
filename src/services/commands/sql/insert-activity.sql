INSERT INTO activity (
  id,
  workspace_id,
  entity_type,
  entity_id,
  actor_id,
  action,
  diff,
  created_at
)
VALUES (
  :id,
  :workspaceId,
  :entityType,
  :entityId,
  :actorId,
  :action,
  :diff,
  :createdAt
);
