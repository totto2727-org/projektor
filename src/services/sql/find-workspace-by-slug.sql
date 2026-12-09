SELECT id, name, slug, brand, created_at
FROM workspaces
WHERE slug = :slug
LIMIT 1
