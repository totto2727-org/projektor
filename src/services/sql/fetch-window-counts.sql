WITH input AS (
  SELECT
    CAST(:workspaceId AS TEXT) AS workspace_id,
    CAST(:projectId AS TEXT) AS project_id,
    CAST(:since AS INTEGER) AS since_ts,
    CAST(:until AS INTEGER) AS until_ts,
    CAST(:createdUntil AS INTEGER) AS created_until
)
SELECT
  (
    SELECT COUNT(*)
    FROM issue_leases l
    INNER JOIN issues i ON l.issue_id = i.id
    WHERE l.workspace_id = input.workspace_id
      AND i.project_id = input.project_id
      AND l.release_reason = 'expired'
      AND l.released_at >= input.since_ts
      AND l.released_at <= input.until_ts
  ) AS leaseExpiries,
  (
    SELECT COUNT(*)
    FROM issue_file_claims c
    INNER JOIN issues i ON c.issue_id = i.id
    WHERE c.workspace_id = input.workspace_id
      AND i.project_id = input.project_id
      AND c.release_reason = 'agent_ended'
      AND c.released_at >= input.since_ts
      AND c.released_at <= input.until_ts
  ) AS abandonedClaims,
  (
    SELECT COUNT(*)
    FROM issue_gate_rejections g
    INNER JOIN issues i ON g.issue_id = i.id
    WHERE g.workspace_id = input.workspace_id
      AND i.project_id = input.project_id
      AND g.occurred_at >= input.since_ts
      AND g.occurred_at <= input.until_ts
  ) AS gateRejections,
  (
    SELECT COUNT(*)
    FROM wip_cap_denials w
    WHERE w.workspace_id = input.workspace_id
      AND w.project_id = input.project_id
      AND w.occurred_at >= input.since_ts
      AND w.occurred_at <= input.until_ts
  ) AS wipCapPressure,
  (
    SELECT COUNT(*)
    FROM issues i
    WHERE i.workspace_id = input.workspace_id
      AND i.project_id = input.project_id
      AND i.created_at <= input.created_until
      AND i.done_at < :doneBefore
  ) AS doneBeforeWindow
FROM input
INNER JOIN projects p ON p.id = input.project_id AND p.workspace_id = input.workspace_id
LIMIT 1
