import { expect, layer, onTestFinished } from '@effect/vitest'
import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { createUserToken } from '#commands/user-tokens.ts'
import { corePlatformLayer } from '#contracts/runtime-platform.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { issueWorkspaceToken } from '#services/workspace-token.ts'
import { createTestDatabase } from '@/test/database.ts'

layer(corePlatformLayer)('credential cryptography', (it) => {
  it.effect('workspace credentials retain their 32-byte format and lookup digest', () =>
    Effect.gen(function* () {
      const { token, hash } = yield* issueWorkspaceToken()

      expect(token).toMatch(/^pk_[0-9a-f]{64}$/u)
      expect(hash).toBe(yield* Effect.promise(async () => sha256Hex(token)))
    }),
  )

  it.effect('uses caller-supplied randomness for workspace credentials', () =>
    Effect.gen(function* () {
      const fixedRandom = SecureRandom.make((size) => new Uint8Array(size))
      const { token } = yield* issueWorkspaceToken().pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Verify caller-supplied deterministic bytes take precedence over the suite's real source.
        Effect.provideService(SecureRandom.SecureRandom, fixedRandom),
      )

      expect(token).toMatch(/^pk_0{64}$/u)
    }),
  )

  it.effect('personal credentials persist the existing lookup digest, not the returned token', () =>
    Effect.gen(function* () {
      const { close, db, sqlite } = createTestDatabase()
      onTestFinished(close)
      sqlite.exec(`INSERT INTO users (id, email, name, created_at) VALUES ('u', 'u@example.test', 'User', 1)`)

      const { token } = yield* createUserToken({ db, userId: 'u' }, { name: 'Personal', scopes: ['read'] })

      expect(token).toMatch(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}){2}$/u)
      expect(sqlite.prepare('SELECT token_hash FROM api_tokens WHERE user_id = ?').get('u')).toMatchObject({
        token_hash: yield* Effect.promise(async () => sha256Hex(token)),
      })
    }),
  )
})
