import { Effect } from 'effect'
import { flattenError } from 'zod'
import type { output } from 'zod'

import { SubmitFeedbackSchema } from '#contracts/inputs/feedback.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle } from '#db'
import { feedback } from '#db/schema/feedback.ts'

import { commandUuid } from './command-uuid.ts'
import { ValidationError } from './errors.ts'

type FeedbackSubmission = output<typeof SubmitFeedbackSchema>

export interface FeedbackSubmissionSource {
  id: string
  workspace_id: string
  project_id: string
}

export const parseSubmitFeedbackBody = function parseSubmitFeedbackBody(rawBody: unknown): FeedbackSubmission {
  const parsed = SubmitFeedbackSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  return parsed.data
}

export const insertFeedbackRow = Effect.fn('insertFeedbackRow')(function* (
  db: D1Database,
  source: FeedbackSubmissionSource,
  input: FeedbackSubmission,
) {
  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* Effect.promise(async () =>
    drizzle(db)
      .insert(feedback)
      .values({
        id,
        sourceId: source.id,
        workspaceId: source.workspace_id,
        projectId: source.project_id,
        rating: input.rating,
        ratingScale: input.ratingScale,
        body: input.body,
        submitterLabel: input.submitterLabel,
        sourceUrl: input.sourceUrl,
        appVersion: input.appVersion,
        status: 'new',
        createdAt: now,
      })
      .run(),
  )
  return id
})
