WITH input AS (
  SELECT
    CAST(:cursorTime AS INTEGER) AS cursor_time,
    CAST(:cursorId AS TEXT) AS cursor_id
)
SELECT
  m.id,
  m.workspace_id AS workspaceId,
  m.scope,
  m.agent_id AS agentId,
  m.body,
  m.created_at AS createdAt
FROM agent_messages m
CROSS JOIN input
WHERE m.workspace_id = :workspaceId
  AND m.scope = :scope
  AND (
    m.created_at > input.cursor_time
    OR (m.created_at = input.cursor_time AND m.id > input.cursor_id)
  )
ORDER BY m.created_at ASC, m.id ASC
LIMIT :limit;
