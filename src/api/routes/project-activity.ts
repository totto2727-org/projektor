import { Effect, String, Predicate } from 'effect'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { listProjectActivity } from '#api/services/project-activity.ts'
import { serviceContext } from '#api/services/types.ts'

export const projectActivityRoutes = [
  workspaceRoute('GET', '/api/projects/:id/activity', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      const since = httpContext.url.searchParams.get('since') ?? undefined
      const limit = httpContext.url.searchParams.get('limit') ?? undefined
      return jsonResponse(
        yield* listProjectActivity(ctx, {
          projectId: pathParam(httpContext, 'id'),
          since: Predicate.isNotNullish(since) && String.isNonEmpty(since) ? Number(since) : undefined,
          limit: Predicate.isNotNullish(limit) && String.isNonEmpty(limit) ? Number(limit) : undefined,
        }),
      )
    }),
  ),
]
