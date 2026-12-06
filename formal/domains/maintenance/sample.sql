SELECT
(SELECT count(*) FROM activity WHERE workspace_id='cron-w' AND id LIKE 'cron-old-%') AS oldActivity,
(SELECT count(*) FROM activity WHERE id='cron-safe') AS futureActivity,
(SELECT count(*) FROM wiki_notifications WHERE id='cron-future') AS futureNotice,
(SELECT count(*) FROM wiki_notifications WHERE id='cron-old') AS oldNotice,
(SELECT count(*) FROM agent_sessions WHERE id='cron-ended') AS hasEnded,
(SELECT count(*) FROM agent_sessions WHERE id='cron-live') AS liveSession,
(SELECT count(*) FROM agent_sessions WHERE id='cron-lease') AS historicalSession,
(SELECT count(*) FROM issue_leases WHERE id='cron-l' AND released_at=2) AS releasedLease,
(SELECT count(*) FROM agent_messages WHERE id='cron-msg') AS messages,
(SELECT count(*) FROM agent_messages WHERE id='cron-msg' AND agent_id='cron-ended') AS messageStillAttached,
(SELECT count(*) FROM wiki_fts WHERE rowid IN (900000001,900000002)) AS strays,
(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='cron_formal_block') AS faultInstalled
