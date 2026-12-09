UPDATE issue_leases
SET release_reason = 'issue_closed', released_at = :releasedAt
WHERE workspace_id = :workspaceId
  AND issue_id = :issueId
  AND released_at IS NULL;
