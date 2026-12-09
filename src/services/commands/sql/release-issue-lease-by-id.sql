UPDATE issue_leases
SET release_reason = :releaseReason, released_at = :releasedAt
WHERE id = :id;
