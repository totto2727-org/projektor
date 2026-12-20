DELETE FROM sprints
WHERE id = :id
  AND workspace_id = :workspaceId;
