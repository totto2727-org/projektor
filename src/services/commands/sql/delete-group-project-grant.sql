DELETE FROM group_project_grants
WHERE group_id = :groupId
  AND project_id = :projectId;
