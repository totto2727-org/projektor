import { Effect } from 'effect'
import { makeCoreClient } from 'projektor/core-client'

import { publicRoute, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { apiReply } from '#api/services/reply.ts'
import { createShareToken, revokeShareToken } from '#api/services/share.ts'
import { serviceContext } from '#api/services/types.ts'
import { ApiSharedIssue } from '#contracts/api-public.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// Authenticated router — POST/DELETE /api/issues/:id/share

// Unauthenticated router — GET /api/share/:token

export const shareIssuesRoutes = [
  workspaceRoute('POST', '/api/issues/:id/share', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const issueId = pathParam(httpContext, 'id')
      const result = yield* createShareToken(ctx, issueId)
      return jsonResponse(result, HTTP_CREATED)
    }),
  ),
  workspaceRoute('DELETE', '/api/issues/:id/share', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const issueId = pathParam(httpContext, 'id')
      yield* revokeShareToken(ctx, issueId)
      return jsonResponse({ ok: true })
    }),
  ),
]

export const sharePublicRoutes = [
  publicRoute('GET', '/api/share/:token', (httpContext) =>
    Effect.gen(function* () {
      const token = pathParam(httpContext, 'token')
      const issue = yield* apiReply(ApiSharedIssue, makeCoreClient(httpContext.env.CORE).apiGetSharedIssue(token))
      return jsonResponse(issue)
    }),
  ),
  publicRoute('GET', '/api/share/:token/logo', (httpContext) => {
    const token = pathParam(httpContext, 'token')
    return Effect.tryPromise({
      try: async () =>
        httpContext.env.CORE.fetch(new Request(`https://core.internal/share-logo/${encodeURIComponent(token)}`)),
      catch: (error) => error,
    })
  }),
]
