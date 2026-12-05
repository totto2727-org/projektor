import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import { describe, expect, onTestFinished, test } from 'vite-plus/test'

import { createUserToken } from '#commands/user-tokens.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { issueWorkspaceToken } from '#services/workspace-token.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

const withTokenCrypto = Effect.provide([BrowserCrypto.layerSecureRandom, BrowserCrypto.layerDigest])

describe('credential cryptography', () => {
  test('workspace credentials retain their 32-byte format and lookup digest', async () => {
    const { token, hash } = await runTestEffect(issueWorkspaceToken().pipe(withTokenCrypto))

    expect(token).toMatch(/^pk_[0-9a-f]{64}$/u)
    expect(hash).toBe(await sha256Hex(token))
  })

  test('personal credentials persist the existing lookup digest, not the returned token', async () => {
    const { close, db, sqlite } = createTestDatabase()
    onTestFinished(close)
    sqlite.exec(`INSERT INTO users (id, email, name, created_at) VALUES ('u', 'u@example.test', 'User', 1)`)

    const { token } = await runTestEffect(
      createUserToken({ db, userId: 'u' }, { name: 'Personal', scopes: ['read'] }).pipe(withTokenCrypto),
    )

    expect(token).toMatch(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}){2}$/u)
    expect(sqlite.prepare('SELECT token_hash FROM api_tokens WHERE user_id = ?').get('u')).toMatchObject({
      token_hash: await sha256Hex(token),
    })
  })
})
