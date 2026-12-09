import { Effect, Result, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { AddCommentSchema, DeleteCommentSchema, UpdateCommentSchema } from '#contracts/inputs/comments.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Queries } from '#db/reylo.ts'

import { assertIssueAccess } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ForbiddenError, NotFoundError, ValidationError } from './errors.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import deleteIssueCommentQuery from './sql/delete-issue-comment.sql'
import findIssueCommentQuery from './sql/find-issue-comment.sql'
import insertIssueCommentQuery from './sql/insert-issue-comment.sql'
import updateIssueCommentQuery from './sql/update-issue-comment.sql'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-870: build (without executing) the comment INSERT, for a caller that has already
 * validated issue visibility/permissions itself (e.g. updateIssue, recording a completion
 * report) and wants to fold this insert into its own ctx.db.batch() instead of paying for
 * addComment's separate assertIssueVisible re-check and its own round trip. addComment
 * runs the same statement, so the row shape (incl. authorKind) has one source of truth.
 */
export const buildAddCommentInsertStatement = (
  ctx: ServiceCtx,
  opts: Readonly<{ id: string; issueId: string; body: string; now: number }>,
): ReturnType<ReturnType<typeof d1Queries>['prepare']> =>
  d1Queries(ctx.db).prepare(insertIssueCommentQuery, {
    authorId: ctx.userId,
    authorKind: ctx.authKind,
    body: opts.body,
    createdAt: opts.now,
    id: opts.id,
    issueId: opts.issueId,
    updatedAt: opts.now,
  })

// oxlint-disable-next-line rules/prefer-non-unknown-decode -- API and Web independently send unvalidated inputs through the Core service binding.
const decodeAdd = Schema.decodeUnknownEffect(AddCommentSchema)
const decodeUpdate = Schema.decodeUnknownResult(UpdateCommentSchema)
const decodeDelete = Schema.decodeUnknownResult(DeleteCommentSchema)

export const addComment = Effect.fn('addComment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  const { issueId, body } = yield* decodeAdd(input).pipe(Effect.mapError(ValidationError.fromSchemaError))

  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  const statement = yield* buildAddCommentInsertStatement(ctx, { body, id, issueId, now })

  yield* Effect.promise(async () => statement.run())

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: 'comment.created',
      projectId,
      data: { id, issueId, authorId: ctx.userId },
    }),
  )

  return { id }
}, Effect.uninterruptible)

export const updateComment = Effect.fn('updateComment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const { issueId, commentId, body } = Result.getOrThrowWith(decodeUpdate(input), ValidationError.fromSchemaError)

  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })

  const queries = d1Queries(ctx.db)
  const comment = yield* queries.run('updateComment.find', findIssueCommentQuery, { commentId, issueId })

  if (!comment) {
    return yield* Effect.fail(new NotFoundError('Comment not found'))
  }
  if (comment.authorId !== ctx.userId) {
    return yield* Effect.fail(new ForbiddenError('Forbidden'))
  }

  yield* queries.run('updateComment.update', updateIssueCommentQuery, {
    body,
    commentId,
    updatedAt: currentEpochSeconds(),
  })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'comment.updated', projectId, data: { id: commentId, issueId } }),
  )

  return { ok: true }
}, Effect.uninterruptible)

export const deleteComment = Effect.fn('deleteComment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const { issueId, commentId } = Result.getOrThrowWith(decodeDelete(input), ValidationError.fromSchemaError)

  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })

  const queries = d1Queries(ctx.db)
  const comment = yield* queries.run('deleteComment.find', findIssueCommentQuery, { commentId, issueId })

  if (!comment) {
    return yield* Effect.fail(new NotFoundError('Comment not found'))
  }

  const canDelete = comment.authorId === ctx.userId || ctx.role === 'admin' || ctx.role === 'owner'
  if (!canDelete) {
    return yield* Effect.fail(new ForbiddenError('Forbidden'))
  }

  yield* queries.run('deleteComment.delete', deleteIssueCommentQuery, { commentId })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'comment.deleted', projectId, data: { id: commentId, issueId } }),
  )

  return { ok: true }
}, Effect.uninterruptible)

export { listComments } from './comment-read.ts'
