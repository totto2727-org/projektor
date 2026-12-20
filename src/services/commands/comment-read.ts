import { Effect, Schema } from 'effect'

import { ListCommentsSchema } from '#contracts/inputs/comments.ts'
import { listComments as queryComments } from '#services/comments.ts'
import type { DataQueryError } from '#services/errors.ts'

import { assertIssueAccess } from './access.ts'
import type { ForbiddenError, NotFoundError } from './errors.ts'
import { ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The Core service binding receives unvalidated arguments from its calling Worker.
const decodeList = Schema.decodeUnknownEffect(ListCommentsSchema)

export const listComments = Effect.fn('listComments')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<
  Effect.Success<ReturnType<typeof queryComments>>,
  DataQueryError | ForbiddenError | NotFoundError | ValidationError
> {
  const { issueId } = yield* decodeList(input).pipe(Effect.mapError(ValidationError.fromSchemaError))

  yield* assertIssueAccess(ctx, issueId, 'read')
  return yield* queryComments(ctx.db, ctx.workspaceId, issueId)
})
