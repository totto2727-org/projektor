import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { Digest } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateUserTokenSchema } from '#contracts/inputs/user-tokens.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { commandUuid } from './command-uuid.ts'
import { ForbiddenError } from './errors.ts'

const decodeCreateUserToken = Schema.decodeUnknownResult(CreateUserTokenSchema)

/*
 * These handlers run pre-workspace-context (login/token minting are user-scoped,
 * not workspace-scoped), so they take a narrower ctx than ServiceCtx.
 */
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

  /*
   * PROJ-17: when minting a workspace-scoped token, the caller must be a member
   * of that workspace. Omitting workspaceId mints a user-scoped token (NULL in DB),
   * which is valid across all workspaces the user is a member of.
   */
  if (Predicate.isNotNullish(workspaceId)) {
    const member = yield* Effect.promise(async () =>
      ctx.db
        .prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
        .bind(workspaceId, ctx.userId)
        .first(),
    )
    if (!member) {
      throw new ForbiddenError()
    }
  }

  const rawToken = (yield* commandUuid) + (yield* commandUuid)
  const digest = yield* Digest.Digest
  const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(rawToken))

  const scopeList: (typeof CreateUserTokenSchema.Type)['scopes'][number][] = [...scopes]
  const orm = drizzle(ctx.db, { schema })
  const insert = orm.insert(schema.apiTokens).values(
    fieldsInOrder([
      ['id', yield* commandUuid],
      ['workspaceId', workspaceId],
      ['userId', ctx.userId],
      ['name', name],
      ['tokenHash', hash],
      ['scopes', scopeList],
      ['expiresAt', expiresAt],
      ['createdAt', currentEpochSeconds()],
    ]),
  )
  yield* Effect.promise(async () => insert.run())

  return { token: rawToken }
}, Effect.uninterruptible)

export const deleteUserToken = async function deleteUserToken(ctx: UserCtx, id: string): Promise<{ ok: boolean }> {
  /*
   * PROJ-923: null agent_sessions.token_id explicitly (ON DELETE SET NULL isn't
   * guaranteed on D1, PROJ-407), in the same batch as the delete.
   */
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
