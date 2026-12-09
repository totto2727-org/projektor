SELECT
  credential_id AS credentialId,
  token_id AS tokenId,
  issue_id AS issueId
FROM agent_sessions
WHERE id = :id
  AND workspace_id = :workspaceId
LIMIT 1;
