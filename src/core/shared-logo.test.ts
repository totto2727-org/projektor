import { afterEach, assert, expect, layer } from '@effect/vitest'
import { Effect, Iterable } from 'effect'

import { createShareToken } from '#commands/share.ts'
import { streamR2Fixture } from '#tests/r2-stream.ts'
import { runTestEffect, testPlatformLayer } from '#tests/run-effect.ts'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import type { CoreEnvironment } from './environment.ts'
import { handleSharedLogoRequest } from './shared-logo.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

interface BinaryFixture {
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  env: CoreEnvironment
  bytes: Uint8Array
  cancel: (reason?: unknown) => void
  buffer: () => never
  request: (method?: string) => Request<unknown, CfProperties>
  get: R2Bucket['get']
}

const fixture = async function fixture(): Promise<BinaryFixture> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at,brand) VALUES ('w','Workspace','workspace',1,'{"logoR2Key":"w/logo"}');
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','owner',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('p','w','Project','PRJ',1,1);
    INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at)
      VALUES ('i','w','p',1,'Issue','backlog','medium','u',1,1);
  `)
  const bytes = new Uint8Array([0, 255, 7, 128])
  const { bucket, get, cancel, buffer } = await streamR2Fixture({ key: 'w/logo', bytes, contentType: 'image/png' })
  const env: CoreEnvironment = {
    DB: database.db,
    KV: inMemoryKV(),
    OAUTH_KV: inMemoryKV(),
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    R2: bucket,
  }
  const { token } = await runTestEffect(
    createShareToken({ db: env.DB, kv: env.KV, r2: env.R2, workspaceId: 'w', userId: 'u', role: 'owner' }, 'i'),
  )
  const request = (method = 'GET'): Request<unknown, CfProperties> =>
    new Request(`https://core.internal/share-logo/${token}`, { method })
  return { ...database, env, request, bytes, get, cancel, buffer }
}

layer(testPlatformLayer)('core shared logo binary delivery', (it) => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  it.effect('streams the exact body and forwards cancellation without buffering', () =>
    Effect.gen(function* () {
      const testFixture = yield* Effect.promise(fixture)
      const response = yield* handleSharedLogoRequest(testFixture.request(), testFixture.env)
      const other = yield* handleSharedLogoRequest(testFixture.request(), testFixture.env)
      assert.exists(response)

      expect([response.status, response.headers.get('content-type')]).toStrictEqual([200, 'image/png'])

      const { body } = response
      assert.exists(body)
      const reader = body.getReader()
      const result = yield* Effect.promise(async () => reader.read())

      expect(result.value).toStrictEqual(testFixture.bytes)

      yield* Effect.promise(async () => reader.cancel('disconnected'))

      expect(testFixture.cancel).toHaveBeenCalledWith('disconnected')

      assert.exists(other?.body)
      const otherReader = other.body.getReader()
      const otherResult = yield* Effect.promise(async () => otherReader.read())

      expect(otherResult.value).toStrictEqual(testFixture.bytes)

      yield* Effect.promise(async () => otherReader.cancel())

      expect(testFixture.buffer).not.toHaveBeenCalled()
    }),
  )

  it.effect('rechecks the share creator membership before touching storage', () =>
    Effect.gen(function* () {
      const testFixture = yield* Effect.promise(fixture)
      testFixture.sqlite.exec('DELETE FROM workspace_members')
      const resolvedValue = yield* handleSharedLogoRequest(testFixture.request(), testFixture.env)

      expect(resolvedValue?.status).toBe(404)
      expect(testFixture.get).not.toHaveBeenCalled()
    }),
  )

  it.effect('closes the authorized logo stream on HEAD without buffering it', () =>
    Effect.gen(function* () {
      const testFixture = yield* Effect.promise(fixture)
      const response = yield* handleSharedLogoRequest(testFixture.request('HEAD'), testFixture.env)

      expect(response?.status).toBe(200)
      expect(response?.body).toBeNull()
      expect(testFixture.cancel).toHaveBeenCalledOnce()
      expect(testFixture.buffer).not.toHaveBeenCalled()
    }),
  )

  it.effect('refuses revoked or archived share sources and unsupported methods', () =>
    Effect.gen(function* () {
      const testFixture = yield* Effect.promise(fixture)
      testFixture.sqlite.exec('UPDATE projects SET archived_at = 2')
      const result = yield* handleSharedLogoRequest(testFixture.request(), testFixture.env)

      expect(result?.status).toBe(404)

      const resolvedValue = yield* handleSharedLogoRequest(testFixture.request('POST'), testFixture.env)

      expect(resolvedValue?.status).toBe(405)
      expect(
        yield* handleSharedLogoRequest(new Request('https://core.internal/unrelated'), testFixture.env),
      ).toBeUndefined()
      expect(testFixture.get).not.toHaveBeenCalled()
    }),
  )
})
