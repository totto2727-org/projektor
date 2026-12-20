SELECT agent_wip_limit AS agentWipLimit
FROM projects
WHERE id = :projectId
  AND workspace_id = :workspaceId
LIMIT 1;
