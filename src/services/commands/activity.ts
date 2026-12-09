import { Effect, Predicate } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { commandUuid } from './command-uuid.ts'
import insertActivityQuery from './sql/insert-activity.sql'
import type { ServiceCtx } from './types.ts'

type ActivityInput = Readonly<{
  entityType: 'issue' | 'wiki_page' | 'project' | 'group'
  entityId: string
  action: 'created' | 'updated' | 'deleted'
  diff?: Record<string, unknown>
}>

const activityParams = (
  ctx: ServiceCtx,
  opts: ActivityInput,
  id: string,
): Readonly<{
  action: ActivityInput['action']
  actorId: string
  createdAt: number
  diff: string | null
  entityId: string
  entityType: ActivityInput['entityType']
  id: string
  workspaceId: string
}> => ({
  action: opts.action,
  actorId: ctx.userId,
  createdAt: currentEpochSeconds(),
  diff: sqlNullable(Predicate.isNotNullish(opts.diff) ? JSON.stringify(opts.diff) : undefined),
  entityId: opts.entityId,
  entityType: opts.entityType,
  id,
  workspaceId: ctx.workspaceId,
})

export const insertActivity = Effect.fn('insertActivity')(function* (
  ctx: ServiceCtx,
  opts: ActivityInput,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const id = yield* commandUuid
  yield* d1Commands(ctx.db).run(insertActivityQuery, activityParams(ctx, opts, id))
})

export const recordActivity = async function recordActivity(ctx: ServiceCtx, opts: ActivityInput): Promise<void> {
  await insertActivityQuery.run(ctx.db, activityParams(ctx, opts, SecureRandom.uuidV4Unsafe()))
}
