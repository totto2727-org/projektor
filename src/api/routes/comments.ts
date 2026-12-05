import { jsonBodyFields } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { addComment, deleteComment, listComments, updateComment } from '#api/services/comments.ts'
import { resolveIssueIdParam } from '#api/services/issues.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

/*
 * Reads accept a ref ("PROJ-42") as well as a UUID so the browser doesn't have to
 * resolve one before asking (PROJ-438). Writes stay UUID-only — they're never on a
 * first-paint path, so there's nothing to gain for the extra surface.
 */

export const commentsRoutes = [
  workspaceRoute('GET', '/api/issues/:issueId/comments', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const issueId = await resolveIssueIdParam(ctx, pathParam(httpContext, 'issueId'))
      return jsonResponse(await listComments(ctx, { issueId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/issues/:issueId/comments', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const issueId = pathParam(httpContext, 'issueId')
    const raw = await jsonBodyFields(httpContext.request)
    try {
      return jsonResponse(await addComment(ctx, { issueId, ...raw }), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/issues/:issueId/comments/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const issueId = pathParam(httpContext, 'issueId')
    const commentId = pathParam(httpContext, 'id')
    const raw = await jsonBodyFields(httpContext.request)
    try {
      return jsonResponse(await updateComment(ctx, { issueId, commentId, ...raw }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/issues/:issueId/comments/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const issueId = pathParam(httpContext, 'issueId')
    const commentId = pathParam(httpContext, 'id')
    try {
      return jsonResponse(await deleteComment(ctx, { issueId, commentId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
