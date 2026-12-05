import { makeCoreClient } from 'projektor/core-client'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { publicRoute, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { apiReply } from '#api/services/reply.ts'
import { createShareToken, revokeShareToken } from '#api/services/share.ts'
import { serviceContext } from '#api/services/types.ts'
import { ApiSharedIssue } from '#contracts/api-public.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// Authenticated router — POST/DELETE /api/issues/:id/share

// Unauthenticated router — GET /api/share/:token

export const shareIssuesRoutes = [
  workspaceRoute('POST', '/api/issues/:id/share', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const issueId = pathParam(httpContext, 'id')
    try {
      const result = await createShareToken(ctx, issueId)
      return jsonResponse(result, HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/issues/:id/share', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const issueId = pathParam(httpContext, 'id')
    try {
      await revokeShareToken(ctx, issueId)
      return jsonResponse({ ok: true })
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]

export const sharePublicRoutes = [
  publicRoute('GET', '/api/share/:token', async (httpContext) => {
    const token = pathParam(httpContext, 'token')
    try {
      const issue = await apiReply(ApiSharedIssue, makeCoreClient(httpContext.env.CORE).apiGetSharedIssue(token))
      return jsonResponse(issue)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  publicRoute('GET', '/api/share/:token/logo', async (httpContext) => {
    const token = pathParam(httpContext, 'token')
    return httpContext.env.CORE.fetch(new Request(`https://core.internal/share-logo/${encodeURIComponent(token)}`))
  }),
]
