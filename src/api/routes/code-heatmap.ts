import { String, Predicate } from 'effect'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { getCodeHeatmap } from '#api/services/code-heatmap.ts'
import { serviceContext } from '#api/services/types.ts'

export const codeHeatmapRoutes = [
  workspaceRoute('GET', '/api/projects/:id/code-heatmap', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const since = httpContext.url.searchParams.get('since') ?? undefined
      const until = httpContext.url.searchParams.get('until') ?? undefined
      const prefix = httpContext.url.searchParams.get('prefix') ?? undefined
      const mode = httpContext.url.searchParams.get('mode') ?? undefined
      return jsonResponse(
        await getCodeHeatmap(ctx, {
          projectId: pathParam(httpContext, 'id'),
          since: Predicate.isNotNullish(since) && String.isNonEmpty(since) ? Number(since) : undefined,
          until: Predicate.isNotNullish(until) && String.isNonEmpty(until) ? Number(until) : undefined,
          prefix,
          mode,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
