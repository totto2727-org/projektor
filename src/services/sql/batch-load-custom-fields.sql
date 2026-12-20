SELECT
  cfv.issue_id AS issueId,
  cfd.key,
  cfd.label,
  cfd.type,
  cfv.value
FROM custom_field_values cfv
INNER JOIN custom_field_definitions cfd ON cfd.id = cfv.field_id
WHERE cfd.workspace_id = :workspaceId
  AND cfv.issue_id IN (SELECT value FROM json_each(:issueIdsJson))
