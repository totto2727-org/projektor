INSERT INTO group_project_grants (group_id, project_id, role)
VALUES (:groupId, :projectId, :role)
ON CONFLICT (group_id, project_id) DO UPDATE SET role = excluded.role;
