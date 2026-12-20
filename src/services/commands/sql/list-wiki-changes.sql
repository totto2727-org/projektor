SELECT
  a.id,
  a.action,
  a.entity_id AS entityId,
  a.actor_id AS actorId,
  CASE WHEN a.action = 'deleted' THEN a.diff ELSE NULL END AS diff,
  a.created_at AS createdAt,
  p.slug AS pageSlug,
  p.title AS pageTitle,
  p.project_id AS pageProjectId,
  p.deleted_at AS pageDeletedAt
FROM activity a
LEFT JOIN wiki_pages p ON p.id = a.entity_id
WHERE a.workspace_id = :workspaceId
  AND a.entity_type = 'wiki_page'
  AND a.created_at > :since
ORDER BY a.created_at ASC
LIMIT :limit;
