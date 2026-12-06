import { Effect } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { addComment, deleteComment, listComments, updateComment } from '#api/services/comments.ts'
import { resolveIssueIdParam } from '#api/services/issues.ts'
import { serviceContext } from '#api/services/types.ts'
import { ValidationError } from '#contracts/errors.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { CommentBody } from '#contracts/inputs/comments.ts'

const commentPayload = HttpServerRequest.schemaBodyJson(CommentBody).pipe(
  Effect.catchTag('SchemaError', (failure) => Effect.fail(ValidationError.fromSchemaError(failure))),
)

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
  workspaceRoute('POST', '/api/issues/:issueId/comments', {
    payload: commentPayload,
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const issueId = pathParam(httpContext, 'issueId')

      return jsonResponse(await addComment(ctx, { issueId, body: payload.body }), HTTP_CREATED)
    },
  }),
  workspaceRoute('PATCH', '/api/issues/:issueId/comments/:id', {
    payload: commentPayload,
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const issueId = pathParam(httpContext, 'issueId')
      const commentId = pathParam(httpContext, 'id')

      return jsonResponse(await updateComment(ctx, { issueId, commentId, body: payload.body }))
    },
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
