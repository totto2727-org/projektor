SELECT
  i.id,
  i.project_id AS projectId,
  i.parent_id AS parentId,
  i.type_id AS typeId,
  i.title,
  i.body,
  i.status,
  i.status_category AS statusCategory,
  i.ready_at AS readyAt,
  i.claimed_at AS claimedAt,
  i.done_at AS doneAt,
  i.completion_report_at AS completionReportAt,
  i.in_review_at AS inReviewAt,
  i.review_bounce_count AS reviewBounceCount,
  ts.is_review_step AS statusReviewFlag
FROM issues i
LEFT JOIN task_statuses ts
  ON ts.id = i.status_id
  AND ts.workspace_id = :statusWorkspaceId
WHERE i.id = :id
  AND i.workspace_id = :workspaceId
LIMIT 1;
