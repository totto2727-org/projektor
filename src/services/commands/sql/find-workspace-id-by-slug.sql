SELECT id
FROM workspaces
WHERE slug = :slug
LIMIT 1;
