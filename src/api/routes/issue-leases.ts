import { Effect } from 'effect'

import { firstQueryValues, workspaceRoute, jsonResponse } from '#api/http/route.ts'
import { listIssueLeases } from '#api/services/issue-leases.ts'
import { serviceContext } from '#api/services/types.ts'

// PROJ-932: workspace-wide REST parity for MCP's list_issue_leases. GET /api/issues/:id/leases
// (routes/issues.ts) stays as the single-issue view; this is the equivalent of
// /api/file-claims and /api/agents for leases.

export const issueLeasesRoutes = [
  workspaceRoute('GET', '/api/issue-leases', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { issueId, agentId, projectId, includeStale } = firstQueryValues(httpContext)

      return jsonResponse(yield* listIssueLeases(ctx, { issueId, agentId, projectId, includeStale }))
    }),
  ),
]
