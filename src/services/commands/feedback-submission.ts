import { Effect } from 'effect'
import { flattenError } from 'zod'
import type { output } from 'zod'

import { SubmitFeedbackSchema } from '#contracts/inputs/feedback.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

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
    db
      .prepare(
        `INSERT INTO feedback
       (id, source_id, workspace_id, project_id, rating, rating_scale, body, submitter_label,
        source_url, app_version, status, linked_issue_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, ?)`,
      )
      .bind(
        id,
        source.id,
        source.workspace_id,
        source.project_id,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.rating ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.ratingScale ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.body ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.submitterLabel ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.sourceUrl ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The feedback INSERT requires a D1 binding for every optional submission field.
        input.appVersion ?? null,
        now,
      )
      .run(),
  )
  return id
})
