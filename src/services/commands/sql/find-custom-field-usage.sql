SELECT issue_id AS issueId
FROM custom_field_values
WHERE field_id = :fieldId
LIMIT 1;
