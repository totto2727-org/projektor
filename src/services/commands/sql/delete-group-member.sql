DELETE FROM user_group_members
WHERE group_id = :groupId
  AND user_id = :userId;
