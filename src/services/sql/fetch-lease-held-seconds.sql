WITH input AS (
  SELECT CAST(:workspaceId AS TEXT) AS workspace_id
)
SELECT
  l.issue_id AS issueId,
  l.claimed_at AS claimedAt,
  l.released_at AS releasedAt,
  i.done_at AS doneAt
FROM input
INNER JOIN issues i ON i.workspace_id = input.workspace_id AND i.project_id = :projectId
INNER JOIN issue_leases l ON l.issue_id = i.id AND l.workspace_id = input.workspace_id
WHERE i.done_at IS NOT NULL
  AND i.done_at >= :since
  AND i.done_at <= :until
