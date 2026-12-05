import { ByteSize, Effect, Schema } from 'effect'
import { HttpIncomingMessage, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { coreResult } from '@/core.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'

import { BatchReviewForm, HTTP_SEE_OTHER, feedbackHref, sourcePath } from './contract.ts'
import { readSource } from './data.ts'
import { requireFormMutation } from './form.ts'
import { HEADERS } from './response.ts'
import type { FeedbackHandler } from './response.ts'

const MAX_BATCH_REVIEW_FORM_KIB = 320
const Reviewed = Schema.Struct({ updated: Schema.Number })
const readBatch = HttpServerRequest.schemaBodyUrlParams(BatchReviewForm).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(MAX_BATCH_REVIEW_FORM_KIB)),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select one or more different feedback submissions.')),
)

export const reviewSelected = (sourceId: string): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const { feedbackIds, status } = yield* readBatch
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
    yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(Reviewed, core.webBulkReviewFeedback(proof, { feedbackIds, projectId: project.projectId })),
    )
    const location = feedbackHref(project, sourcePath(sourceId), status)
    return HttpServerResponse.redirect(location, { status: HTTP_SEE_OTHER, headers: HEADERS })
  })
