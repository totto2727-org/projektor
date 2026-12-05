import { ByteSize, Effect, Schema } from 'effect'
import { HttpIncomingMessage, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Converted } from '#contracts/web-schemas/feedback.ts'
import { coreResult } from '@/core.ts'
import { issueHref, readIssue } from '@/effect-ui/issues/data.ts'
import type { PageFailure, RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import type { FunctionContext } from '@/server/function-context.ts'

import {
  BatchConvertForm,
  BatchReviewForm,
  HTTP_SEE_OTHER,
  feedbackHref,
  linkedIssueHref,
  sourcePath,
} from './contract.ts'
import type { FeedbackProject } from './contract.ts'
import { readSource } from './data.ts'
import { requireFormMutation } from './form.ts'
import { HEADERS } from './response.ts'
import type { FeedbackHandler } from './response.ts'

const MAX_BATCH_FORM_KIB = 320
const MAX_BATCH_FORM = ByteSize.kibibytes(MAX_BATCH_FORM_KIB)
const Reviewed = Schema.Struct({ updated: Schema.Number })
const BulkConverted = Schema.Struct({ ...Converted.fields, convertedCount: Schema.Number })
const readReview = HttpServerRequest.schemaBodyUrlParams(BatchReviewForm).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BATCH_FORM),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select one or more different feedback submissions.')),
)
const readConvert = HttpServerRequest.schemaBodyUrlParams(BatchConvertForm).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BATCH_FORM),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select at least two different feedback submissions.')),
)

const resolveBatch = (
  sourceId: string,
  feedbackIds: typeof BatchConvertForm.Type.feedbackIds,
): Effect.Effect<{ project: FeedbackProject; context: FunctionContext }, PageFailure, RequestServices> =>
  Effect.gen(function* () {
    const { data, project } = yield* readSource(sourceId, '')
    const byId = new Map(data.rows.map((row) => [row.id, row] as const))
    const matched = feedbackIds.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
    if (matched.length !== feedbackIds.length) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'One or more feedback submissions were not found in this source.')
    }
    if (matched.some((row) => row.status === 'actioned' || isNonEmptyText(row.linkedIssueId))) {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_CONFLICT,
        message: 'One or more submissions are already linked to an issue. Review the current selection and try again.',
      })
    }
    const context = yield* resolveFunctionContext(project, { requireProject: true })
    return { project, context }
  })

export const reviewSelected = (sourceId: string): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const { feedbackIds, status } = yield* readReview
    const { project, context } = yield* resolveBatch(sourceId, feedbackIds)
    yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(Reviewed, core.webBulkReviewFeedback(proof, { feedbackIds, projectId: project.projectId })),
    )
    const location = feedbackHref(project, sourcePath(sourceId), status)
    return HttpServerResponse.redirect(location, { status: HTTP_SEE_OTHER, headers: HEADERS })
  })

export const convertSelected = (sourceId: string): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const { feedbackIds } = yield* readConvert
    const { project, context } = yield* resolveBatch(sourceId, feedbackIds)
    const { selection } = context.scope
    if (selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Selected project is not accessible.')
    }
    const location = yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(BulkConverted, core.webBulkConvertFeedback(proof, { feedbackIds, projectId: project.projectId })).pipe(
        Effect.flatMap(({ id }) =>
          readIssue(
            { core, request: proof.request },
            { workspace: selection.workspace, identifier: id, projectId: project.projectId },
          ).pipe(
            Effect.map((issue) =>
              issueHref({
                ...issue,
                project_key: selection.project.slug ?? undefined,
                workspaceSlug: project.workspaceSlug,
              }),
            ),
            // The conversion already committed. A failed lookup must not suggest resubmitting it.
            Effect.orElseSucceed(() => linkedIssueHref(project, id)),
          ),
        ),
      ),
    )
    return HttpServerResponse.redirect(location, { status: HTTP_SEE_OTHER, headers: HEADERS })
  })
