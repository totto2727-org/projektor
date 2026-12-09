UPDATE issues
SET status_category = :statusCategory
WHERE status_id = :statusId
  AND workspace_id = :workspaceId;
