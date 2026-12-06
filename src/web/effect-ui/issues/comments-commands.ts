import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import type { HttpRouter, HttpServerRequest } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'

import { TrimmedIssueCommentText } from '#contracts/free-text.ts'
import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { CommandOkSchema } from '#core/web/command-contract.ts'
import { coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'

import { authorizedIssue, decodeIssueForm, issueHeaders } from './commands.ts'
import { CommentDraft, CommentTarget, commentWrites, issueCommentsAnchor } from './comments-contract.ts'
import { HTTP_SEE_OTHER } from './contract.ts'
import { issueHref } from './data.ts'

export type ReportCommentFailure = (
  failure: PageFailure,
  recovery?: { back: string; draft?: typeof CommentDraft.Type },
) => Effect.Effect<HttpServerResponse.HttpServerResponse>
type CommentWrite = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  PageFailure,
  RequestServices | HttpServerRequest.HttpServerRequest
>

const editForm = decodeIssueForm(CommentDraft)
const deleteForm = decodeIssueForm(CommentTarget)
const decodeBody = Schema.decodeEffect(TrimmedIssueCommentText)
const respondToWrite = (
  back: string,
  report: ReportCommentFailure,
  draft?: typeof CommentDraft.Type,
): {
  onSuccess: (result: typeof CommandOkSchema.Type) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  onFailure: (failure: PageFailure) => Effect.Effect<HttpServerResponse.HttpServerResponse>
} => ({
  onSuccess: (result) =>
    result.ok
      ? Effect.succeed(HttpServerResponse.redirect(back, { status: HTTP_SEE_OTHER, headers: issueHeaders }))
      : report(
          new ApiError({ kind: 'schema', status: HTTP_BAD_GATEWAY, message: 'The comment change was not confirmed.' }),
          { back, draft },
        ),
  onFailure: (failure) => report(failure, { back, draft }),
})

const edit = (report: ReportCommentFailure): CommentWrite =>
  Effect.gen(function* () {
    const form = yield* editForm
    const { context, issue, project, workspace } = yield* authorizedIssue(form)
    const back = `${issueHref({ ...issue, workspaceSlug: workspace.slug })}#${issueCommentsAnchor}`
    const draft = {
      workspaceSlug: workspace.slug,
      projectId: project.id,
      issueId: issue.id,
      commentId: form.commentId,
      body: form.body,
    }
    const written = runBrowserCommand(context, ({ core, proof }) =>
      Effect.gen(function* () {
        const body = yield* decodeBody(form.body).pipe(
          Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Enter a comment within the length limit.')),
        )
        return yield* coreResult(
          CommandOkSchema,
          core.webUpdateComment(proof, { issueId: issue.id, commentId: form.commentId, body }),
        )
      }),
    )
    return yield* Effect.matchEffect(written, respondToWrite(back, report, draft))
  })

const remove = (report: ReportCommentFailure): CommentWrite =>
  Effect.gen(function* () {
    const form = yield* deleteForm
    const { context, issue, workspace } = yield* authorizedIssue(form)
    const back = `${issueHref({ ...issue, workspaceSlug: workspace.slug })}#${issueCommentsAnchor}`
    const written = runBrowserCommand(context, ({ core, proof }) =>
      coreResult(CommandOkSchema, core.webDeleteComment(proof, { issueId: issue.id, commentId: form.commentId })),
    )
    return yield* Effect.matchEffect(written, respondToWrite(back, report))
  })

const respond = (
  operation: CommentWrite,
  report: ReportCommentFailure,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices | HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const { invalidate } = yield* RequestServices
    return yield* operation.pipe(
      Effect.matchEffect({ onFailure: (error) => report(error), onSuccess: Effect.succeed }),
      Effect.ensuring(invalidate),
    )
  })

export const commentCommandRoutes = (
  report: ReportCommentFailure,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const handlers = HttpApiBuilder.group(commentWrites, 'comments', (group) =>
    group
      .handleRaw('edit', () => respond(edit(report), report))
      .handleRaw('delete', () => respond(remove(report), report)),
  )
  return HttpApiBuilder.layer(commentWrites).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Register comment form handlers with the feature's edit and delete error renderer.
    Layer.provide([handlers, HttpServer.layerServices]),
  )
}
