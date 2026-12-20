UPDATE attachments
SET review_status = :reviewStatus
WHERE id = :attachmentId
  AND workspace_id = :workspaceId
  AND entity_type = 'issue'
  AND entity_id = :issueId
  AND kind IN ('file', 'url')
  AND EXISTS (
    SELECT 1
    FROM issues i
    INNER JOIN projects p
      ON p.id = i.project_id
      AND p.workspace_id = i.workspace_id
    WHERE i.id = attachments.entity_id
      AND i.workspace_id = attachments.workspace_id
      AND p.archived_at IS NULL
  )
RETURNING id;
