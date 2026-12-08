import { String, Array, Iterable, Predicate, Effect, Function, Number } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import {
  BulkFeedbackIdsSchema,
  ConvertFeedbackSchema,
  ListFeedbackSchema,
  UpdateFeedbackSchema,
} from '#contracts/inputs/feedback.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import * as feedbackQueries from '#services/feedback.ts'

import { canWriteProject, requireProjectAccess, requireProjectInWorkspace } from './access.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors.ts'
import { readFeedbackOrigins } from './feedback-source-origins.ts'
import { insertFeedbackRow, parseSubmitFeedbackBody } from './feedback-submission.ts'
import type { FeedbackSubmissionSource } from './feedback-submission.ts'
import { createIssueFromFeedback } from './issues.ts'
import { inChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

const FEEDBACK_READ_GROUP_SIZE = 90
const ACTIVE_SOURCE_FLAG = 1
const POSITIVE_THUMBS_THRESHOLD = 0
const CONVERTED_TITLE_MAX_LENGTH = 120
const NO_RATINGS = 0
const PERCENT_MULTIPLIER = 100

const requireProjectWriteAccess = async function requireProjectWriteAccess(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  await requireProjectInWorkspace(ctx, projectId)
  const role = await requireProjectAccess(ctx, projectId)
  if (!canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

const readAuthorizedProjectFeedback = function readAuthorizedProjectFeedback<A, E>(
  ctx: ServiceCtx,
  projectId: string,
  makeQuery: () => Effect.Effect<A, E>,
): Effect.Effect<A, unknown> {
  return Effect.gen(function* () {
    yield* Effect.tryPromise({ try: async () => requireProjectInWorkspace(ctx, projectId), catch: Function.identity })
    yield* Effect.tryPromise({ try: async () => requireProjectAccess(ctx, projectId), catch: Function.identity })
    return yield* makeQuery()
  })
}

export const hashFeedbackToken = function hashFeedbackToken(token: string): Effect.Effect<string> {
  return sha256Hex(token)
}

interface SubmitSourceRow extends FeedbackSubmissionSource {
  is_active: number
  allowed_origins: string | null
  revoked_at: number | null
}

const resolveFeedbackSource = async function resolveFeedbackSource(
  db: D1Database,
  tokenHash: string,
): Promise<SubmitSourceRow> {
  const source = await db
    .prepare(
      `SELECT id, workspace_id, project_id, is_active, allowed_origins, revoked_at
       FROM feedback_sources WHERE token_hash = ?`,
    )
    .bind(tokenHash)
    .first<SubmitSourceRow>()

  // Unknown or revoked → treated as an invalid credential (route maps NotFound → 401).
  if (!source || Predicate.isNotNullish(source.revoked_at)) {
    throw new NotFoundError('Invalid feedback token')
  }
  // Inactive → the credential is real but the source is paused (kill switch) → 403.
  if (source.is_active !== ACTIVE_SOURCE_FLAG) {
    throw new ForbiddenError('Feedback source is inactive')
  }

  return source
}

export const submitFeedback = Effect.fn('submitFeedback')(function* (
  db: D1Database,
  { token, body, origin }: { token: string; body: unknown; origin?: string },
) {
  const tokenHash = yield* hashFeedbackToken(token)
  const source = yield* Effect.promise(async () => resolveFeedbackSource(db, tokenHash))
  const input = parseSubmitFeedbackBody(body)
  const allowedOrigins = yield* Effect.fromResult(readFeedbackOrigins(source.allowed_origins))
  const shouldReflectOrigin =
    Predicate.isNotNullish(origin) && String.isNonEmpty(origin) && allowedOrigins?.includes(origin) === true
  const id = yield* insertFeedbackRow(db, source, input)
  return { id, ...(shouldReflectOrigin ? { corsAllowOrigin: origin } : undefined) }
})

export interface FeedbackView {
  id: string
  sourceId: string
  sourceName?: string
  rating?: number
  ratingScale?: string
  body?: string
  submitterLabel?: string
  sourceUrl?: string
  appVersion?: string
  status: string
  linkedIssueId?: string
  createdAt: number
}

export const feedbackView = (row: feedbackQueries.FeedbackJoinRow): FeedbackView => ({
  id: row.id,
  sourceId: row.source_id,
  ...(Predicate.isNullish(row.source_name) ? undefined : { sourceName: row.source_name }),
  ...(Predicate.isNullish(row.rating) ? undefined : { rating: row.rating }),
  ...(Predicate.isNullish(row.rating_scale) ? undefined : { ratingScale: row.rating_scale }),
  ...(Predicate.isNullish(row.body) ? undefined : { body: row.body }),
  ...(Predicate.isNullish(row.submitter_label) ? undefined : { submitterLabel: row.submitter_label }),
  ...(Predicate.isNullish(row.source_url) ? undefined : { sourceUrl: row.source_url }),
  ...(Predicate.isNullish(row.app_version) ? undefined : { appVersion: row.app_version }),
  status: row.status,
  ...(Predicate.isNullish(row.linked_issue_id) ? undefined : { linkedIssueId: row.linked_issue_id }),
  createdAt: row.created_at,
})

export const listFeedback = Effect.fn('listFeedback')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<FeedbackView[], unknown> {
  const parsed = ListFeedbackSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, status, sourceId } = parsed.data

  const results = yield* readAuthorizedProjectFeedback(ctx, projectId, () =>
    feedbackQueries.listFeedback(ctx.db, ctx.workspaceId, { projectId, status, sourceId }),
  )

  return results.map((row) => feedbackView(row))
})

// REST always passes the URL path's projectId (scoping the lookup, 404 on mismatch);
// MCP omits it and the row's own project_id is used instead.
const requireWritableFeedbackProject = async function requireWritableFeedbackProject(
  ctx: ServiceCtx,
  feedbackId: string,
  projectId: string | undefined,
): Promise<string> {
  const clauses = ['id = ?', 'workspace_id = ?']
  const binds: unknown[] = [feedbackId, ctx.workspaceId]
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    clauses.push('project_id = ?')
    binds.push(projectId)
  }
  const feedbackProject = await ctx.db
    .prepare(`SELECT project_id FROM feedback WHERE ${clauses.join(' AND ')}`)
    .bind(...binds)
    .first<string>('project_id')
  if (Predicate.isNullish(feedbackProject)) {
    throw new NotFoundError('Feedback not found')
  }
  await requireProjectWriteAccess(ctx, feedbackProject)
  return feedbackProject
}

export const updateFeedbackStatus = Effect.fn('updateFeedbackStatus')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const parsed = UpdateFeedbackSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, feedbackId, status } = parsed.data

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () => requireWritableFeedbackProject(ctx, feedbackId, projectId),
  })

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare('UPDATE feedback SET status = ? WHERE id = ? AND workspace_id = ?')
        .bind(status, feedbackId, ctx.workspaceId)
        .run(),
  })

  return { ok: true }
}, Effect.uninterruptible)

const ratingLabel = function ratingLabel(rating: number | null, scale: string | null): string {
  if (Predicate.isNullish(rating)) {
    return 'Rating'
  }
  if (scale === 'thumbs') {
    return rating > POSITIVE_THUMBS_THRESHOLD ? '👍 Positive' : '👎 Negative'
  }
  return `${rating}★`
}

type ConversionFields = Pick<
  feedbackQueries.FeedbackJoinRow,
  'rating' | 'rating_scale' | 'body' | 'submitter_label' | 'linked_issue_id'
>

const feedbackFooter = (feedback: Pick<ConversionFields, 'submitter_label' | 'rating' | 'rating_scale'>): string => {
  const submitter = String.isNonEmpty(feedback.submitter_label ?? '') ? ` by ${feedback.submitter_label}` : ''
  const rating = Predicate.isNotNullish(feedback.rating)
    ? `, rating: ${feedback.rating} (${feedback.rating_scale})`
    : ''
  return `— submitted via feedback source${submitter}${rating}`
}

export const convertFeedbackToIssue = Effect.fn('convertFeedbackToIssue')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string; number?: number }, unknown, SecureRandom.SecureRandom> {
  const parsed = ConvertFeedbackSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, feedbackId } = parsed.data

  const resolvedProjectId = yield* Effect.tryPromise({
    try: async () => requireWritableFeedbackProject(ctx, feedbackId, projectId),
    catch: Function.identity,
  })

  const fb = yield* Effect.promise(async () =>
    ctx.db
      .prepare(
        `SELECT rating, rating_scale, body, submitter_label, status, linked_issue_id
       FROM feedback WHERE id = ? AND project_id = ? AND workspace_id = ?`,
      )
      .bind(feedbackId, resolvedProjectId, ctx.workspaceId)
      .first<ConversionFields & Pick<feedbackQueries.FeedbackJoinRow, 'status'>>(),
  )
  if (!fb) {
    return yield* Effect.fail(new NotFoundError('Feedback not found'))
  }
  /*
   * Already converted — reject re-conversion rather than silently creating a
   * second issue or re-linking; the caller should follow the existing linked issue.
   */
  if (String.isNonEmpty(fb.linked_issue_id ?? '')) {
    return yield* Effect.fail(new ConflictError('Feedback already converted to an issue'))
  }

  const body = fb.body ?? ''
  const title = String.isNonEmpty(body)
    ? String.takeLeft(body, CONVERTED_TITLE_MAX_LENGTH)
    : `${ratingLabel(fb.rating, fb.rating_scale)} feedback`
  const footer = feedbackFooter(fb)

  return yield* createIssueFromFeedback(
    ctx,
    {
      projectId: resolvedProjectId,
      title,
      body: [body, '', footer].join('\n'),
      priority: 'medium',
    },
    [feedbackId],
  )
})

export const bulkMarkReviewed = Effect.fn('bulkMarkReviewed')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ updated: number }, unknown> {
  const parsed = BulkFeedbackIdsSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, feedbackIds } = parsed.data

  yield* Effect.tryPromise({ catch: Function.identity, try: async () => requireProjectWriteAccess(ctx, projectId) })

  const changes = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      inChunks(feedbackIds, async (chunk) => {
        const placeholders = chunk.map(() => '?').join(', ')
        const result = await ctx.db
          .prepare(
            `UPDATE feedback SET status = 'reviewed'
         WHERE id IN (${placeholders}) AND project_id = ? AND workspace_id = ?`,
          )
          .bind(...chunk, projectId, ctx.workspaceId)
          .run()
        return [result.meta.changes]
      }),
  })

  return { updated: Number.sumAll(changes) }
}, Effect.uninterruptible)

export const bulkConvertToIssue = Effect.fn('bulkConvertToIssue')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string; number?: number; convertedCount: number }, unknown, SecureRandom.SecureRandom> {
  const parsed = BulkFeedbackIdsSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, feedbackIds } = parsed.data

  yield* Effect.tryPromise({
    try: async () => requireProjectWriteAccess(ctx, projectId),
    catch: Function.identity,
  })

  // Each group keeps IN's duplicate handling before the public missing/linked checks.
  const reads = Array.chunksOf(feedbackIds, FEEDBACK_READ_GROUP_SIZE).map((chunk) => {
    const placeholders = chunk.map(() => '?').join(', ')
    return ctx.db
      .prepare(
        `SELECT id, rating, rating_scale, body, submitter_label, linked_issue_id
         FROM feedback WHERE id IN (${placeholders}) AND project_id = ? AND workspace_id = ?`,
      )
      .bind(...chunk, projectId, ctx.workspaceId)
  })
  const batches = yield* Effect.promise(async () =>
    ctx.db.batch<ConversionFields & Pick<feedbackQueries.FeedbackJoinRow, 'id'>>(reads),
  )
  const rows = batches.flatMap((batch) => batch.results)
  if (rows.length !== feedbackIds.length) {
    return yield* Effect.fail(new NotFoundError('Feedback not found'))
  }
  /*
   * All-or-nothing: any row already converted rejects the whole batch rather than
   * partially converting or silently re-linking.
   */
  if (rows.some((row) => String.isNonEmpty(row.linked_issue_id ?? ''))) {
    return yield* Effect.fail(new ConflictError('One or more selected items are already linked to an issue'))
  }

  const byId = new Map(rows.map((row) => [row.id, row]))
  const orderedRows = feedbackIds.map((id) => byId.get(id)).filter((row) => Predicate.isNotNullish(row))
  const body = orderedRows
    .map((fb, index) => {
      const footer = feedbackFooter(fb)
      return [`${Number.increment(index)}. ${ratingLabel(fb.rating, fb.rating_scale)}`, fb.body ?? '', footer].join(
        '\n',
      )
    })
    .join('\n\n')

  const issue = yield* createIssueFromFeedback(
    ctx,
    {
      projectId,
      title: `${feedbackIds.length} feedback items`,
      body,
      priority: 'medium',
    },
    feedbackIds,
  )

  return { ...issue, convertedCount: feedbackIds.length }
})

export interface FeedbackVersionSummary {
  appVersion?: string
  totalCount: number
  withCommentCount: number
  thumbsUpPct?: number
  avgFiveStar?: number
  lastSeenAt: number
}

export interface FeedbackSourceSummary {
  sourceId: string
  sourceName?: string
  totalCount: number
  versions: FeedbackVersionSummary[]
}

export const feedbackSummaryView = (results: feedbackQueries.FeedbackSummaryRow[]): FeedbackSourceSummary[] => {
  const bySource = new Map<string, FeedbackSourceSummary>()
  Iterable.forEach(results, (result) => {
    const src: FeedbackSourceSummary = bySource.get(result.source_id) ?? {
      sourceId: result.source_id,
      ...(Predicate.isNullish(result.source_name) ? undefined : { sourceName: result.source_name }),
      totalCount: 0,
      versions: [],
    }
    src.totalCount += result.total
    src.versions.push({
      ...(Predicate.isNullish(result.app_version) ? undefined : { appVersion: result.app_version }),
      totalCount: result.total,
      withCommentCount: result.with_comment_count,
      ...(result.thumbs_total > NO_RATINGS
        ? { thumbsUpPct: Math.round((result.thumbs_up / result.thumbs_total) * PERCENT_MULTIPLIER) }
        : undefined),
      ...(Predicate.isNullish(result.five_star_avg) ? undefined : { avgFiveStar: result.five_star_avg }),
      lastSeenAt: result.last_seen_at,
    })
    bySource.set(result.source_id, src)
  })
  return [...bySource.values()]
}

export const getFeedbackSummary = Effect.fn('getFeedbackSummary')(function* (
  ctx: ServiceCtx,
  input: Readonly<{ projectId: string }>,
): Effect.fn.Return<FeedbackSourceSummary[], unknown> {
  const { projectId } = input

  const results = yield* readAuthorizedProjectFeedback(ctx, projectId, () =>
    feedbackQueries.readFeedbackSummary(ctx.db, ctx.workspaceId, { projectId }),
  )

  return feedbackSummaryView(results)
})
