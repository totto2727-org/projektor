DELETE FROM issue_links
WHERE id = :id
  AND workspace_id = :workspaceId;
