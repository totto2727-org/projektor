import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { commandUuid } from './command-uuid.ts'
import type { ServiceCtx } from './types.ts'

type ActivityInput = Readonly<{
  entityType: 'issue' | 'wiki_page' | 'project' | 'group'
  entityId: string
  action: 'created' | 'updated' | 'deleted'
  diff?: Record<string, unknown>
}>

const writeActivity = async function writeActivity(ctx: ServiceCtx, opts: ActivityInput, id: string): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  await orm.insert(schema.activity).values(
    fieldsInOrder([
      ['id', id],
      ['workspaceId', ctx.workspaceId],
      ['entityType', opts.entityType],
      ['entityId', opts.entityId],
      ['actorId', ctx.userId],
      ['action', opts.action],
      ['diff', opts.diff],
      ['createdAt', currentEpochSeconds()],
    ]),
  )
}

export const insertActivity = Effect.fn('insertActivity')(function* (
  ctx: ServiceCtx,
  opts: ActivityInput,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const id = yield* commandUuid
  yield* Effect.promise(async () => writeActivity(ctx, opts, id))
})

export const recordActivity = async function recordActivity(ctx: ServiceCtx, opts: ActivityInput): Promise<void> {
  await writeActivity(ctx, opts, SecureRandom.uuidV4Unsafe())
}
