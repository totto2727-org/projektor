import { Effect } from 'effect'
import { flattenError } from 'zod'

import { ListCommentsSchema } from '#contracts/inputs/comments.ts'
import { listComments as queryComments } from '#services/comments.ts'
import type { DataQueryError } from '#services/errors.ts'

import { assertIssueAccess } from './access.ts'
import { ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export const listComments = Effect.fn('listComments')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<Effect.Success<ReturnType<typeof queryComments>>, DataQueryError | ValidationError> {
  const parsed = ListCommentsSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { issueId } = parsed.data

  yield* Effect.promise(async () => assertIssueAccess(ctx, issueId, 'read'))
  return yield* queryComments(ctx.db, ctx.workspaceId, issueId)
})
