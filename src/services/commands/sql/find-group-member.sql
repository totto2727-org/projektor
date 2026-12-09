SELECT user_id AS userId
FROM user_group_members
WHERE group_id = :groupId
  AND user_id = :userId
LIMIT 1;
