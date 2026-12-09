INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, expires_at, created_at)
VALUES (:id, :workspaceId, :userId, :name, :tokenHash, :scopes, :expiresAt, :createdAt);
