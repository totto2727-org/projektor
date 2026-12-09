SELECT
  i.id,
  i.created_at AS createdAt,
  i.ready_at AS readyAt,
  i.claimed_at AS claimedAt,
  i.done_at AS doneAt,
  i.in_review_at AS inReviewAt,
  i.review_bounce_count AS reviewBounceCount,
  i.status,
  t.key AS typeKey
FROM issues i
LEFT JOIN task_types t ON i.type_id = t.id
WHERE i.workspace_id = :workspaceId
  AND i.project_id = :projectId
  AND (
    (
      i.created_at <= :createdUntil
      AND (i.done_at IS NULL OR i.done_at >= :doneBefore)
    )
    OR i.status IN ('in_progress', 'in_review')
  )
