import { ByteSize, Effect, Layer, Option, Predicate } from 'effect'
import type { Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import type { ReviewStatus } from '#contracts/review-targets.ts'
import { CommandIdSchema, CommandOkSchema } from '#core/web/command-contract.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import type { BrowserCommandClient } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { issueHeaders } from './commands.ts'
import { AddCommentForm, HTTP_SEE_OTHER } from './contract.ts'
import { readIssue } from './data.ts'
import { REVIEW_NOTE_PATH, REVIEW_STATUS_PATH, ReviewStatusForm, reviewHref } from './review-contract.ts'
import type { ReviewIdentity } from './review-contract.ts'

type ReviewTarget = typeof ReviewIdentity.Type
type ReviewRequest = RequestServices | HttpServerRequest.HttpServerRequest
const MAX_REVIEW_FORM_KIB = 128
const formSize = ByteSize.kibibytes(MAX_REVIEW_FORM_KIB)

const decode = <A, I extends Readonly<Record<string, string | undefined>>>(
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, PageFailure, HttpServerRequest.HttpServerRequest> =>
  HttpServerRequest.schemaBodyUrlParams(schema).pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, formSize),
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Check the review form and submit it again.')),
  )

const readStatus = decode(ReviewStatusForm)
const readNote = decode(AddCommentForm)

const authorizeForm = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/x-www-form-urlencoded') {
    yield* new ScopeError(HTTP_BAD_REQUEST, 'Submit the review form from the issue page.')
  }
})

const writeReview = <Input extends ReviewTarget, Output>(
  read: Effect.Effect<Input, PageFailure, HttpServerRequest.HttpServerRequest>,
  command: (client: BrowserCommandClient, input: Input) => Effect.Effect<Output, PageFailure>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, ReviewRequest> =>
  Effect.gen(function* () {
    yield* authorizeForm
    const input = yield* read
    const services = yield* RequestServices
    const context = yield* resolveFunctionContext(input, { requireWorkspace: true, requireProject: true })
    const { selection } = context.scope
    if (selection.kind !== 'project' || Predicate.isNotNullish(selection.project.archived_at)) {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Review changes require an active project.')
    }
    const { workspace, project } = selection
    const { core, request } = services
    const issue = yield* readIssue(
      { core, request: browserRequest(request) },
      { workspace, identifier: input.issueId, projectId: project.id },
    )
    yield* runBrowserCommand(context, (client) => command(client, { ...input, issueId: issue.id }))
    const href = reviewHref({ ...issue, workspaceSlug: workspace.slug })
    return HttpServerResponse.redirect(href, { status: HTTP_SEE_OTHER, headers: issueHeaders })
  })

const updateStatus = writeReview(readStatus, ({ core, proof }, { issueId, attachmentId, status }) => {
  const selected = status === 'clear' ? Option.none<ReviewStatus>() : Option.some(status)
  const result = core.webSetAttachmentReviewStatus(proof, { issueId, attachmentId, status: Option.getOrNull(selected) })
  return coreResult(CommandOkSchema, result).pipe(
    Effect.filterOrFail(
      ({ ok }) => ok,
      () => new ApiError({ kind: 'schema', status: HTTP_BAD_GATEWAY, message: 'The review change was not confirmed.' }),
    ),
  )
})
const addNote = writeReview(readNote, ({ core, proof }, { issueId, body }) =>
  coreResult(CommandIdSchema, core.webAddComment(proof, { issueId, body })),
)

export const reviewRoutes = (
  onFailure: (failure: PageFailure) => Effect.Effect<HttpServerResponse.HttpServerResponse>,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const outcome = { onFailure, onSuccess: Effect.succeed<HttpServerResponse.HttpServerResponse> }
  const status = Effect.matchEffect(updateStatus, outcome)
  const note = Effect.matchEffect(addNote, outcome)
  return Layer.mergeAll(
    HttpRouter.add('POST', REVIEW_STATUS_PATH, status),
    HttpRouter.add('POST', REVIEW_NOTE_PATH, note),
  )
}
