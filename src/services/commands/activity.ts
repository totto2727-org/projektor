import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { commandUuid } from './command-uuid.ts'
import type { ServiceCtx } from './types.ts'

export const insertActivity = Effect.fn('insertActivity')(function* (
  ctx: ServiceCtx,
  opts: Readonly<{
    entityType: 'issue' | 'wiki_page' | 'project' | 'group'
    entityId: string
    action: 'created' | 'updated' | 'deleted'
    diff?: Record<string, unknown>
  }>,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const orm = drizzle(ctx.db, { schema })
  const insert = orm.insert(schema.activity).values(
    fieldsInOrder([
      ['id', yield* commandUuid],
      ['workspaceId', ctx.workspaceId],
      ['entityType', opts.entityType],
      ['entityId', opts.entityId],
      ['actorId', ctx.userId],
      ['action', opts.action],
      ['diff', opts.diff],
      ['createdAt', currentEpochSeconds()],
    ]),
  )
  yield* Effect.promise(async () => insert)
})

export const recordActivity = async function recordActivity(...args: Parameters<typeof insertActivity>): Promise<void> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Promise-based group, project and wiki writes await the persisted audit entry before continuing.
  return Effect.runPromise(insertActivity(...args).pipe(Effect.provide(BrowserCrypto.layerSecureRandom)))
}
