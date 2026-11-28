import { BrowserCrypto } from '@effect/platform-browser'
import { Predicate, Effect, String, Option } from 'effect'
import { flattenError } from 'zod'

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
import * as feedbackQueries from '#services/feedback.ts'

import { assertProjectAccess, isWorkspaceAdmin, requireProjectInWorkspace } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

const ACTIVE_SOURCE_FLAG = 1
const INACTIVE_SOURCE_FLAG = 0
const TOKEN_PREVIEW_LENGTH = 12

export interface FeedbackSourceView {
  id: string
  name: string
  description: string | null
  isActive: boolean
  allowedOrigins: string[] | null
  tokenPreview: string
  createdAt: number
  revokedAt: number | null
}

export interface FeedbackSourceDetailView extends FeedbackSourceView {
  projectId: string
}

const parseAllowedOrigins = function parseAllowedOrigins(stored: string | null): string[] | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Source management stores allowedOrigins as JSON and returns historical values without revalidating them.
  return Predicate.isString(stored) && String.isNonEmpty(stored) ? (JSON.parse(stored) as string[]) : undefined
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

export const createFeedbackSource = async function createFeedbackSource(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ id: string; token: string }> {
  const parsed = CreateFeedbackSourceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { projectId, name, description, allowedOrigins } = parsed.data

  await requireProjectInWorkspace(ctx, projectId)
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }

  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise command returns the credential only after its hash is stored in D1.
  return Effect.runPromise(
    Effect.gen(function* () {
      const token = yield* newRawToken
      const tokenHash = yield* Effect.promise(async () => sha256Hex(token))
      const id = yield* commandUuid
      const now = currentEpochSeconds()

      yield* Effect.promise(async () =>
        ctx.db
          .prepare(
            `INSERT INTO feedback_sources
       (id, token_hash, workspace_id, project_id, name, description, is_active,
        allowed_origins, created_by, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL)`,
          )
          .bind(
            id,
            tokenHash,
            ctx.workspaceId,
            projectId,
            name,
            // oxlint-disable-next-line unicorn/no-null -- The source INSERT requires a D1 binding for its optional configuration.
            description ?? null,
            // oxlint-disable-next-line unicorn/no-null -- The source INSERT requires a D1 binding for its optional configuration.
            allowedOrigins ? JSON.stringify(allowedOrigins) : null,
            ctx.userId,
            now,
          )
          .run(),
      )

      return { id, token }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

export const listFeedbackSources = async function listFeedbackSources(
  ctx: ServiceCtx,
  input: unknown,
): Promise<FeedbackSourceView[]> {
  const parsed = ListFeedbackSourcesSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { projectId } = parsed.data

  await requireProjectInWorkspace(ctx, projectId)
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }

  // oxlint-disable-next-line rules/no-effect-runtime-run -- The feedback source list command needs authorized rows to build public token previews.
  const results = await Effect.runPromise(feedbackQueries.listFeedbackSources(ctx.db, ctx.workspaceId, { projectId }))

  return results.map((result) => ({
    id: result.id,
    name: result.name,
    description: result.description,
    isActive: result.is_active === ACTIVE_SOURCE_FLAG,
    // oxlint-disable-next-line unicorn/no-null -- The feedback source response includes allowedOrigins as null when no list is configured.
    allowedOrigins: parseAllowedOrigins(result.allowed_origins) ?? null,
    tokenPreview: `${String.takeLeft(result.token_hash, TOKEN_PREVIEW_LENGTH)}…`,
    createdAt: result.created_at,
    revokedAt: result.revoked_at,
  }))
}

export const getFeedbackSource = async function getFeedbackSource(
  ctx: ServiceCtx,
  input: unknown,
): Promise<FeedbackSourceDetailView> {
  const parsed = GetFeedbackSourceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }

  // oxlint-disable-next-line rules/no-effect-runtime-run -- The feedback detail command reads the source before checking access to its project.
  const row = await Effect.runPromise(
    feedbackQueries.findFeedbackSourceById(ctx.db, ctx.workspaceId, parsed.data.sourceId),
  )
  if (!row) {
    throw new NotFoundError('Feedback source not found')
  }
  await assertProjectAccess(ctx, row.project_id, {
    mode: 'read',
    notFoundMessage: 'Feedback source not found',
    projectLoadedFromWorkspaceRow: true,
  })
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    isActive: row.is_active === ACTIVE_SOURCE_FLAG,
    // oxlint-disable-next-line unicorn/no-null -- The feedback source response includes allowedOrigins as null when no list is configured.
    allowedOrigins: parseAllowedOrigins(row.allowed_origins) ?? null,
    tokenPreview: `${String.takeLeft(row.token_hash, TOKEN_PREVIEW_LENGTH)}…`,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }
}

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

export const updateFeedbackSource = async function updateFeedbackSource(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ ok: true }> {
  const parsed = UpdateFeedbackSourceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { sourceId, projectId, name, description, isActive } = parsed.data

  await requireActiveSourceAdmin(ctx, sourceId, projectId)

  const sets: string[] = []
  const binds: unknown[] = []
  if (Predicate.isNotNullish(name)) {
    sets.push('name = ?')
    binds.push(name)
  }
  const descriptionUpdate = Option.fromUndefinedOr(description)
  if (Option.isSome(descriptionUpdate)) {
    sets.push('description = ?')
    binds.push(descriptionUpdate.value)
  }
  if (Predicate.isNotNullish(isActive)) {
    sets.push('is_active = ?')
    binds.push(isActive ? ACTIVE_SOURCE_FLAG : INACTIVE_SOURCE_FLAG)
  }
  binds.push(sourceId, ctx.workspaceId)

  await ctx.db
    .prepare(`UPDATE feedback_sources SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ?`)
    .bind(...binds)
    .run()

  return { ok: true }
}

export const rotateFeedbackSourceToken = async function rotateFeedbackSourceToken(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ token: string }> {
  const parsed = RotateFeedbackSourceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { sourceId, projectId } = parsed.data

  await requireActiveSourceAdmin(ctx, sourceId, projectId)

  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise command returns the credential only after its hash is stored in D1.
  return Effect.runPromise(
    Effect.gen(function* () {
      const token = yield* newRawToken
      const tokenHash = yield* Effect.promise(async () => sha256Hex(token))
      yield* Effect.promise(async () =>
        ctx.db
          .prepare('UPDATE feedback_sources SET token_hash = ? WHERE id = ? AND workspace_id = ?')
          .bind(tokenHash, sourceId, ctx.workspaceId)
          .run(),
      )

      return { token }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

export const revokeFeedbackSource = async function revokeFeedbackSource(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ ok: true }> {
  const parsed = RevokeFeedbackSourceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { sourceId, projectId } = parsed.data

  await requireSource(ctx, sourceId, projectId)
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }

  const now = currentEpochSeconds()
  await ctx.db
    .prepare('UPDATE feedback_sources SET revoked_at = ? WHERE id = ? AND workspace_id = ?')
    .bind(now, sourceId, ctx.workspaceId)
    .run()

  return { ok: true }
}
