import { Effect } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
  workspaceRoute('GET', '/api/issues/:issueId/comments', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      const issueId = yield* resolveIssueIdParam(ctx, pathParam(httpContext, 'issueId'))
      return jsonResponse(yield* listComments(ctx, { issueId }))
    }),
  ),
  workspaceRoute('POST', '/api/issues/:issueId/comments', {
    payload: commentPayload,
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const issueId = pathParam(httpContext, 'issueId')

        return jsonResponse(yield* addComment(ctx, { issueId, body: payload.body }), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PATCH', '/api/issues/:issueId/comments/:id', {
    payload: commentPayload,
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const issueId = pathParam(httpContext, 'issueId')
        const commentId = pathParam(httpContext, 'id')

        return jsonResponse(yield* updateComment(ctx, { issueId, commentId, body: payload.body }))
      }),
  }),
  workspaceRoute('DELETE', '/api/issues/:issueId/comments/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const issueId = pathParam(httpContext, 'issueId')
      const commentId = pathParam(httpContext, 'id')

      return jsonResponse(yield* deleteComment(ctx, { issueId, commentId }))
    }),
  ),
]
