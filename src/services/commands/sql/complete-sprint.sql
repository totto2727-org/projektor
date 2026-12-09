UPDATE sprints
SET status = 'completed', updated_at = :updatedAt
WHERE id = :id
  AND workspace_id = :workspaceId;
