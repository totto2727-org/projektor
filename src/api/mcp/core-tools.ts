import { agentMessagesTools } from '#api/mcp/agent-messages.ts'
import { agentsTools } from '#api/mcp/agents.ts'
import { codeHeatmapTools } from '#api/mcp/code-heatmap.ts'
import { commentsTools } from '#api/mcp/comments.ts'
import { customFieldsTools } from '#api/mcp/custom-fields.ts'
import { feedbackTools } from '#api/mcp/feedback.ts'
import { fileClaimsTools } from '#api/mcp/file-claims.ts'
import { filesTools } from '#api/mcp/files.ts'
import { flowMetricsTools } from '#api/mcp/flow-metrics.ts'
import { groupsTools } from '#api/mcp/groups.ts'
import { issueLeasesTools } from '#api/mcp/issue-leases.ts'
import { issueLinksTools } from '#api/mcp/issue-links.ts'
import { issuesTools } from '#api/mcp/issues.ts'
import { playbooksTools } from '#api/mcp/playbooks.ts'
import { projectActivityTools } from '#api/mcp/project-activity.ts'
import { projectsTools } from '#api/mcp/projects.ts'
import { sprintsTools } from '#api/mcp/sprints.ts'
import { taskStatusesTools } from '#api/mcp/task-statuses.ts'
import { taskTypesTools } from '#api/mcp/task-types.ts'
import type { MCPTool } from '#api/mcp/types.ts'
import { wikiTools } from '#api/mcp/wiki.ts'
import { workflowTools } from '#api/mcp/workflow.ts'
import { workspacesTools } from '#api/mcp/workspaces.ts'

export const coreMCPTools: MCPTool[] = [
  ...workspacesTools,
  ...groupsTools,
  ...projectsTools,
  ...projectActivityTools,
  ...issuesTools,
  ...issueLinksTools,
  ...commentsTools,
  ...wikiTools,
  ...filesTools,
  ...taskTypesTools,
  ...taskStatusesTools,
  ...customFieldsTools,
  ...sprintsTools,
  ...feedbackTools,
  ...agentsTools,
  ...fileClaimsTools,
  ...issueLeasesTools,
  ...agentMessagesTools,
  ...workflowTools,
  ...playbooksTools,
  ...flowMetricsTools,
  ...codeHeatmapTools,
]
