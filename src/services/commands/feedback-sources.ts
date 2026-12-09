import { Effect, Function, Predicate, Result, Schema, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  CreateFeedbackSourceSchema,
  GetFeedbackSourceSchema,
  ListFeedbackSourcesSchema,
  RevokeFeedbackSourceSchema,
  RotateFeedbackSourceSchema,
  UpdateFeedbackSourceSchema,
} from '#contracts/inputs/feedback.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle } from '#db'
import { feedbackSources } from '#db/schema/feedback.ts'
import * as feedbackQueries from '#services/feedback.ts'

import { assertProjectAccess, isWorkspaceAdmin, requireProjectInWorkspace } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError } from './errors.ts'
import { readFeedbackOrigins } from './feedback-source-origins.ts'
import type { ServiceCtx } from './types.ts'

const ACTIVE_SOURCE_FLAG = 1
const INACTIVE_SOURCE_FLAG = 0
const TOKEN_PREVIEW_LENGTH = 12

export interface FeedbackSourceView {
  id: string
  name: string
  description?: string
  isActive: boolean
  allowedOrigins?: string[]
  tokenPreview: string
  createdAt: number
  revokedAt?: number
}

export interface FeedbackSourceDetailView extends FeedbackSourceView {
  projectId: string
}

const newRawToken = Effect.gen(function* () {
  const first = yield* commandUuid
  const second = yield* commandUuid
  return `fbk_${first.replaceAll('-', '')}${second.replaceAll('-', '')}`
})

interface SourceRow {
  id: string
  project_id: string
  token_hash: string
  name: string
  description: string | null
  is_active: number
  allowed_origins: string | null
  created_at: number
  revoked_at: number | null
}

/*
 * Resolve a source scoped to the workspace (404 before any role check). Management
 * ops take a sourceId; when projectId is also given (REST routes always pass the
 * URL path's projectId) the source must belong to that project too, so a source
 * from project A can't be mutated via project B's path in the same workspace. MCP
 * tools omit projectId and stay workspace-scoped, matching their existing contract.
 */
const requireSource = async function requireSource(
  ctx: ServiceCtx,
  sourceId: string,
  projectId?: string,
): Promise<SourceRow> {
  const clauses = ['id = ?', 'workspace_id = ?']
  const binds: unknown[] = [sourceId, ctx.workspaceId]
  if (Predicate.isNotNullish(projectId)) {
    clauses.push('project_id = ?')
    binds.push(projectId)
  }
  const row = await ctx.db
    .prepare(
      `SELECT id, project_id, token_hash, name, description, is_active, allowed_origins, created_at, revoked_at
       FROM feedback_sources WHERE ${clauses.join(' AND ')}`,
    )
    .bind(...binds)
    .first<SourceRow>()
  if (!row) {
    throw new NotFoundError('Feedback source not found')
  }
  return row
}

const decodeCreateFeedbackSource = Schema.decodeUnknownResult(CreateFeedbackSourceSchema)
const decodeListFeedbackSources = Schema.decodeUnknownResult(ListFeedbackSourcesSchema)
const decodeGetFeedbackSource = Schema.decodeUnknownResult(GetFeedbackSourceSchema)
const decodeUpdateFeedbackSource = Schema.decodeUnknownResult(UpdateFeedbackSourceSchema)
const decodeRotateFeedbackSource = Schema.decodeUnknownResult(RotateFeedbackSourceSchema)
const decodeRevokeFeedbackSource = Schema.decodeUnknownResult(RevokeFeedbackSourceSchema)

export const createFeedbackSource = Effect.fn('createFeedbackSource')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string; token: string }, unknown, SecureRandom.SecureRandom> {
  const { projectId, name, description, allowedOrigins } = yield* decodeEffectWith(decodeCreateFeedbackSource, input)

  yield* Effect.tryPromise({ try: async () => requireProjectInWorkspace(ctx, projectId), catch: Function.identity })
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  const token = yield* newRawToken
  const tokenHash = yield* sha256Hex(token)
  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* Effect.promise(async () =>
    drizzle(ctx.db)
      .insert(feedbackSources)
      .values({
        id,
        tokenHash,
        workspaceId: ctx.workspaceId,
        projectId,
        name,
        description,
        isActive: ACTIVE_SOURCE_FLAG,
        allowedOrigins: Predicate.isNotNullish(allowedOrigins) ? JSON.stringify(allowedOrigins) : undefined,
        createdBy: ctx.userId,
        createdAt: now,
      })
      .run(),
  )

  return { id, token }
}, Effect.uninterruptible)

export const feedbackSourceView = (row: feedbackQueries.FeedbackSourceListRow): FeedbackSourceView => {
  const allowedOrigins = Result.getOrThrow(readFeedbackOrigins(row.allowed_origins))
  return {
    id: row.id,
    name: row.name,
    ...(Predicate.isNullish(row.description) ? undefined : { description: row.description }),
    isActive: row.is_active === ACTIVE_SOURCE_FLAG,
    ...(Predicate.isNullish(allowedOrigins) ? undefined : { allowedOrigins }),
    tokenPreview: `${String.takeLeft(row.token_hash, TOKEN_PREVIEW_LENGTH)}…`,
    createdAt: row.created_at,
    ...(Predicate.isNullish(row.revoked_at) ? undefined : { revokedAt: row.revoked_at }),
  }
}

export const listFeedbackSources = Effect.fn('listFeedbackSources')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<FeedbackSourceView[], unknown> {
  const { projectId } = yield* decodeEffectWith(decodeListFeedbackSources, input)

  yield* Effect.tryPromise({ try: async () => requireProjectInWorkspace(ctx, projectId), catch: Function.identity })
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  const results = yield* feedbackQueries.listFeedbackSources(ctx.db, ctx.workspaceId, { projectId })

  return results.map((row) => feedbackSourceView(row))
})

export const getFeedbackSource = Effect.fn('getFeedbackSource')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<FeedbackSourceDetailView, unknown> {
  const { sourceId } = yield* decodeEffectWith(decodeGetFeedbackSource, input)

  const row = yield* feedbackQueries.findFeedbackSourceById(ctx.db, ctx.workspaceId, sourceId)
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Feedback source not found'))
  }
  yield* Effect.tryPromise({
    try: async () =>
      assertProjectAccess(ctx, row.project_id, {
        mode: 'read',
        notFoundMessage: 'Feedback source not found',
        projectLoadedFromWorkspaceRow: true,
      }),
    catch: Function.identity,
  })
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
  return {
    ...feedbackSourceView(row),
    projectId: row.project_id,
  }
})

const requireActiveSourceAdmin = async function requireActiveSourceAdmin(
  ctx: ServiceCtx,
  sourceId: string,
  projectId?: string,
): Promise<void> {
  const source = await requireSource(ctx, sourceId, projectId)
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
  if (Predicate.isNotNullish(source.revoked_at)) {
    throw new ConflictError('Feedback source is revoked')
  }
}

export const updateFeedbackSource = Effect.fn('updateFeedbackSource')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const { sourceId, projectId, name, description, clearDescription, isActive } = yield* decodeEffectWith(
    decodeUpdateFeedbackSource,
    input,
  )

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () => requireActiveSourceAdmin(ctx, sourceId, projectId),
  })

  const sets: string[] = []
  const binds: unknown[] = []
  if (Predicate.isNotNullish(name)) {
    sets.push('name = ?')
    binds.push(name)
  }
  if (clearDescription) {
    sets.push('description = NULL')
  } else if (Predicate.isNotNullish(description)) {
    sets.push('description = ?')
    binds.push(description)
  }
  if (Predicate.isNotNullish(isActive)) {
    sets.push('is_active = ?')
    binds.push(isActive ? ACTIVE_SOURCE_FLAG : INACTIVE_SOURCE_FLAG)
  }
  binds.push(sourceId, ctx.workspaceId)

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare(`UPDATE feedback_sources SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ?`)
        .bind(...binds)
        .run(),
  })

  return { ok: true }
}, Effect.uninterruptible)

export const rotateFeedbackSourceToken = Effect.fn('rotateFeedbackSourceToken')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ token: string }, unknown, SecureRandom.SecureRandom> {
  const { sourceId, projectId } = yield* decodeEffectWith(decodeRotateFeedbackSource, input)

  yield* Effect.tryPromise({
    try: async () => requireActiveSourceAdmin(ctx, sourceId, projectId),
    catch: Function.identity,
  })

  const token = yield* newRawToken
  const tokenHash = yield* sha256Hex(token)
  yield* Effect.promise(async () =>
    ctx.db
      .prepare('UPDATE feedback_sources SET token_hash = ? WHERE id = ? AND workspace_id = ?')
      .bind(tokenHash, sourceId, ctx.workspaceId)
      .run(),
  )

  return { token }
}, Effect.uninterruptible)

export const revokeFeedbackSource = Effect.fn('revokeFeedbackSource')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const { sourceId, projectId } = yield* decodeEffectWith(decodeRevokeFeedbackSource, input)

  yield* Effect.tryPromise({ catch: Function.identity, try: async () => requireSource(ctx, sourceId, projectId) })
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  const now = currentEpochSeconds()
  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare('UPDATE feedback_sources SET revoked_at = ? WHERE id = ? AND workspace_id = ?')
        .bind(now, sourceId, ctx.workspaceId)
        .run(),
  })

  return { ok: true }
}, Effect.uninterruptible)
