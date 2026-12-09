import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { Digest } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateUserTokenSchema } from '#contracts/inputs/user-tokens.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { commandUuid } from './command-uuid.ts'
import { ForbiddenError } from './errors.ts'
import insertApiTokenQuery from './sql/insert-api-token.sql'

const decodeCreateUserToken = Schema.decodeUnknownResult(CreateUserTokenSchema)

export interface UserCtx {
  db: D1Database
  userId: string
}

export const getUserWorkspaces = async function getUserWorkspaces(ctx: UserCtx): Promise<Record<string, unknown>[]> {
  const { results } = await ctx.db
    .prepare(
      `SELECT w.id, w.name, w.slug, wm.role
     FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE wm.user_id = ?`,
    )
    .bind(ctx.userId)
    .all()
  return results
}

export const createUserToken = Effect.fn('createUserToken')(function* (
  ctx: UserCtx,
  raw: unknown,
): Effect.fn.Return<{ token: string }, unknown, SecureRandom.SecureRandom | Digest.Digest> {
  const { name, workspaceId, scopes, expiresAt } = yield* decodeEffectWith(decodeCreateUserToken, raw)

  if (Predicate.isNotNullish(workspaceId)) {
    const member = yield* Effect.promise(async () =>
      ctx.db
        .prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
        .bind(workspaceId, ctx.userId)
        .first(),
    )
    if (!member) {
      return yield* Effect.fail(new ForbiddenError())
    }
  }

  const rawToken = (yield* commandUuid) + (yield* commandUuid)
  const digest = yield* Digest.Digest
  const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(rawToken))

  const scopeList: (typeof CreateUserTokenSchema.Type)['scopes'][number][] = [...scopes]
  yield* d1Commands(ctx.db).run(insertApiTokenQuery, {
    createdAt: currentEpochSeconds(),
    expiresAt: sqlNullable(expiresAt),
    id: yield* commandUuid,
    name,
    scopes: JSON.stringify(scopeList),
    tokenHash: hash,
    userId: ctx.userId,
    workspaceId: sqlNullable(workspaceId),
  })

  return { token: rawToken }
}, Effect.uninterruptible)

export const deleteUserToken = async function deleteUserToken(ctx: UserCtx, id: string): Promise<{ ok: boolean }> {
  await ctx.db.batch([
    ctx.db
      .prepare(
        'UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (SELECT id FROM api_tokens WHERE id = ? AND user_id = ?)',
      )
      .bind(id, ctx.userId),
    ctx.db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').bind(id, ctx.userId),
  ])
  return { ok: true }
}
