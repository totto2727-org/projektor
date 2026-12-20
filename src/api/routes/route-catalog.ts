import { agentMessagesRoutes } from './agent-messages.ts'
import { agentsRoutes } from './agents.ts'
import { authRoutes } from './auth.ts'
import { commentsRoutes } from './comments.ts'
import { customFieldsRoutes } from './custom-fields.ts'
import { feedbackPublicRoutes } from './feedback.ts'
import { fileClaimsRoutes } from './file-claims.ts'
import { filesRoutes } from './files.ts'
import { issueLeasesRoutes } from './issue-leases.ts'
import { issueLinksRoutes } from './issue-links.ts'
import { issuesRoutes } from './issues.ts'
import { mcpRoute } from './mcp.ts'
import { oauthMetadataRoutes } from './oauth-metadata.ts'
import { oauthRoutes } from './oauth.ts'
import { playbooksRoutes } from './playbooks.ts'
import { projectRoutes } from './project-routes.ts'
import { realtimeRoutes } from './realtime.ts'
import { shareIssuesRoutes, sharePublicRoutes } from './share.ts'
import { sprintsRoutes } from './sprints.ts'
import { taskStatusesRoutes } from './task-statuses.ts'
import { taskTypesRoutes } from './task-types.ts'
import { wikiPagesRoutes } from './wiki-pages.ts'
import { wikiRoutes } from './wiki.ts'
import { workflowRoutes } from './workflow.ts'

export const apiRoutes = [
  ...projectRoutes,
  ...feedbackPublicRoutes,
  ...oauthMetadataRoutes,
  ...oauthRoutes,
  ...sharePublicRoutes,
  ...authRoutes,
  ...issuesRoutes,
  ...issueLinksRoutes,
  ...commentsRoutes,
  ...shareIssuesRoutes,
  ...wikiRoutes,
  ...wikiPagesRoutes,
  mcpRoute,
  ...filesRoutes,
  ...taskTypesRoutes,
  ...taskStatusesRoutes,
  ...customFieldsRoutes,
  ...sprintsRoutes,
  ...agentsRoutes,
  ...fileClaimsRoutes,
  ...issueLeasesRoutes,
  ...agentMessagesRoutes,
  ...workflowRoutes,
  ...playbooksRoutes,
  ...realtimeRoutes,
]
