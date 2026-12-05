import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { firstQueryValues, workspaceRoute, jsonResponse } from '#api/http/route.ts'
import { claimFiles, listFileClaims, releaseFiles } from '#api/services/file-claims.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const fileClaimsRoutes = [
  workspaceRoute('GET', '/api/file-claims', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { issueId, path, projectId, includeStale } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await listFileClaims(ctx, { issueId, path, projectId, includeStale }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/file-claims', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await claimFiles(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/file-claims/release', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await releaseFiles(ctx, await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
