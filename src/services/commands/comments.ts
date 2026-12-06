import { and, eq } from 'drizzle-orm'
import { Effect, Result, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { AddCommentSchema, DeleteCommentSchema, UpdateCommentSchema } from '#contracts/inputs/comments.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { assertIssueAccess } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ForbiddenError, NotFoundError, ValidationError } from './errors.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-870: build (without executing) the comment INSERT, for a caller that has already
 * validated issue visibility/permissions itself (e.g. updateIssue, recording a completion
 * report) and wants to fold this insert into its own ctx.db.batch() instead of paying for
 * addComment's separate assertIssueVisible re-check and its own round trip. addComment
 * runs the same statement, so the row shape (incl. authorKind) has one source of truth.
 */
export const buildAddCommentInsertStatement = function buildAddCommentInsertStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  opts: Readonly<{ id: string; issueId: string; body: string; now: number }>,
): D1PreparedStatement {
  const query = orm
    .insert(schema.issueComments)
    .values(
      fieldsInOrder([
        ['id', opts.id],
        ['issueId', opts.issueId],
        ['authorId', ctx.userId],
        ['body', opts.body],
        ['createdAt', opts.now],
        ['updatedAt', opts.now],
        /*
         * PROJ-328: stamped from the authenticated principal type, not a caller-supplied
         * field — see ServiceCtx.authKind.
         */
        ['authorKind', ctx.authKind],
      ]),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
}

// oxlint-disable-next-line rules/prefer-non-unknown-decode -- API and Web independently send unvalidated inputs through the Core service binding.
const decodeAdd = Schema.decodeUnknownEffect(AddCommentSchema)
const decodeUpdate = Schema.decodeUnknownResult(UpdateCommentSchema)
const decodeDelete = Schema.decodeUnknownResult(DeleteCommentSchema)

export const addComment = Effect.fn('addComment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  const { issueId, body } = yield* decodeAdd(input).pipe(Effect.mapError(ValidationError.fromSchemaError))

  const projectId = yield* Effect.promise(async () => assertIssueAccess(ctx, issueId, 'edit'))

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  const orm = drizzle(ctx.db, { schema })

  yield* Effect.promise(async () => buildAddCommentInsertStatement(ctx, orm, { body, id, issueId, now }).run())

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: 'comment.created',
      projectId,
      data: { id, issueId, authorId: ctx.userId },
    }),
  )

  return { id }
}, Effect.uninterruptible)

export const updateComment = async function updateComment(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
  const { issueId, commentId, body } = Result.getOrThrowWith(decodeUpdate(input), ValidationError.fromSchemaError)

  const projectId = await assertIssueAccess(ctx, issueId, 'edit')

  const orm = drizzle(ctx.db, { schema })
  const comment = await orm
    .select({
      id: schema.issueComments.id,
      authorId: schema.issueComments.authorId,
    })
    .from(schema.issueComments)
    .where(and(eq(schema.issueComments.id, commentId), eq(schema.issueComments.issueId, issueId)))
    .get()

  if (!comment) {
    throw new NotFoundError('Comment not found')
  }
  if (comment.authorId !== ctx.userId) {
    throw new ForbiddenError('Forbidden')
  }

  await orm
    .update(schema.issueComments)
    .set({ body, updatedAt: currentEpochSeconds() })
    .where(eq(schema.issueComments.id, commentId))

  await broadcastWorkspaceEvent(ctx, { type: 'comment.updated', projectId, data: { id: commentId, issueId } })

  return { ok: true }
}

export const deleteComment = async function deleteComment(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
  const { issueId, commentId } = Result.getOrThrowWith(decodeDelete(input), ValidationError.fromSchemaError)

  const projectId = await assertIssueAccess(ctx, issueId, 'edit')

  const orm = drizzle(ctx.db, { schema })
  const comment = await orm
    .select({
      id: schema.issueComments.id,
      authorId: schema.issueComments.authorId,
    })
    .from(schema.issueComments)
    .where(and(eq(schema.issueComments.id, commentId), eq(schema.issueComments.issueId, issueId)))
    .get()

  if (!comment) {
    throw new NotFoundError('Comment not found')
  }

  const canDelete = comment.authorId === ctx.userId || ctx.role === 'admin' || ctx.role === 'owner'
  if (!canDelete) {
    throw new ForbiddenError('Forbidden')
  }

  await orm.delete(schema.issueComments).where(eq(schema.issueComments.id, commentId))

  await broadcastWorkspaceEvent(ctx, { type: 'comment.deleted', projectId, data: { id: commentId, issueId } })

  return { ok: true }
}

export { listComments } from './comment-read.ts'
