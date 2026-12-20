import { Effect, Schema } from 'effect'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { SubmitFeedbackSchema } from '#contracts/inputs/feedback.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { commandUuid } from './command-uuid.ts'
import insertFeedbackQuery from './sql/insert-feedback.sql'

type FeedbackSubmission = typeof SubmitFeedbackSchema.Type

const decodeSubmitFeedback = Schema.decodeUnknownResult(SubmitFeedbackSchema)

export interface FeedbackSubmissionSource {
  id: string
  workspace_id: string
  project_id: string
}

export const parseSubmitFeedbackBody = function parseSubmitFeedbackBody(
  rawBody: unknown,
): Effect.Effect<
  FeedbackSubmission,
  ReturnType<typeof decodeEffectWith<typeof SubmitFeedbackSchema.Type>> extends Effect.Effect<unknown, infer E>
    ? E
    : never
> {
  return decodeEffectWith(decodeSubmitFeedback, rawBody)
}

export const insertFeedbackRow = Effect.fn('insertFeedbackRow')(function* (
  db: D1Database,
  source: FeedbackSubmissionSource,
  input: FeedbackSubmission,
) {
  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* d1Commands(db).run(insertFeedbackQuery, {
    appVersion: sqlNullable(input.appVersion),
    body: input.body,
    createdAt: now,
    id,
    projectId: source.project_id,
    rating: sqlNullable(input.rating),
    ratingScale: sqlNullable(input.ratingScale),
    sourceId: source.id,
    sourceUrl: sqlNullable(input.sourceUrl),
    status: 'new',
    submitterLabel: sqlNullable(input.submitterLabel),
    workspaceId: source.workspace_id,
  })
  return id
})
