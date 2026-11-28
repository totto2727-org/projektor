import { Effect } from 'effect'
import { flattenError } from 'zod'

import { ListCommentsSchema } from '#contracts/inputs/comments.ts'
import { listComments as queryComments } from '#services/comments.ts'

import { assertIssueAccess } from './access.ts'
import { ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export const listComments = async function listComments(
  ctx: ServiceCtx,
  input: unknown,
): Promise<Effect.Success<ReturnType<typeof queryComments>>> {
  const parsed = ListCommentsSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { issueId } = parsed.data

  await assertIssueAccess(ctx, issueId, 'read')
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The comments command returns the query after verifying read access to the issue.
  return Effect.runPromise(queryComments(ctx.db, ctx.workspaceId, issueId))
}
