SELECT gpg.role
FROM group_project_grants gpg
INNER JOIN user_group_members ugm ON ugm.group_id = gpg.group_id
WHERE ugm.user_id = :userId AND gpg.project_id = :projectId
