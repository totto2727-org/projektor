SELECT id
FROM users
WHERE email = :email
LIMIT 1;
