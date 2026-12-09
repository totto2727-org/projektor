SELECT id
FROM agent_sessions
WHERE workspace_id = :workspaceId
  AND status = 'active'
  AND last_heartbeat_at > :cutoff
  AND (
    credential_id = :credentialId
    OR (credential_id IS NULL AND token_id = :tokenId)
  )
ORDER BY last_heartbeat_at DESC
LIMIT 2;
