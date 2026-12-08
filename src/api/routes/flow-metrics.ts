import { Effect, String, Predicate } from 'effect'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { getFlowMetrics } from '#api/services/flow-metrics.ts'
import { serviceContext } from '#api/services/types.ts'

export const flowMetricsRoutes = [
  workspaceRoute('GET', '/api/projects/:id/flow-metrics', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      const since = httpContext.url.searchParams.get('since') ?? undefined
      const until = httpContext.url.searchParams.get('until') ?? undefined
      const granularity = httpContext.url.searchParams.get('granularity') ?? undefined
      return jsonResponse(
        yield* getFlowMetrics(ctx, {
          projectId: pathParam(httpContext, 'id'),
          since: Predicate.isNotNullish(since) && String.isNonEmpty(since) ? Number(since) : undefined,
          until: Predicate.isNotNullish(until) && String.isNonEmpty(until) ? Number(until) : undefined,
          granularity,
        }),
      )
    }),
  ),
]
