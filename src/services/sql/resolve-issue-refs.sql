SELECT
  i.id,
  i.number,
  p.key
FROM issues i
INNER JOIN projects p ON i.project_id = p.id
WHERE i.workspace_id = :workspaceId
  AND (p.key, i.number) IN (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
    FROM json_each(:refsJson)
  )
