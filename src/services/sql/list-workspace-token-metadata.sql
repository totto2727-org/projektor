SELECT
  id,
  name,
  scopes,
  last_used_at AS lastUsedAt,
  expires_at AS expiresAt,
  created_at AS createdAt
FROM api_tokens
WHERE workspace_id = :workspaceId
ORDER BY created_at DESC
