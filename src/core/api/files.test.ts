import { Iterable } from 'effect'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import type { CoreActor } from '#core/authorization.ts'
import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { handleApiBinaryRequest } from './files.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []
interface BinaryFixture {
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  env: CoreEnvironment
  bytes: Uint8Array
  cancel: (reason?: unknown) => void
  request: (method?: string) => Request<unknown, CfProperties>
  get: () => Promise<{ body: ReadableStream<Uint8Array>; httpMetadata: { contentType: string } }>
}

const fixture = function fixture(): BinaryFixture {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES('u','u@example.test','User',1);
    INSERT INTO workspaces(id,name,slug,brand,created_at) VALUES('w','Workspace','workspace','{"logoR2Key":"w/brand-logo/logo"}',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('w','u','owner',1);
  `)
  const cancel = vi.fn<(reason?: unknown) => void>()
  const bytes = new Uint8Array([0, 255, 128, 7])
  const get = vi.fn<() => Promise<{ body: ReadableStream<Uint8Array>; httpMetadata: { contentType: string } }>>(
    // oxlint-disable-next-line typescript/require-await -- R2 get returns a Promise and each call must allocate a fresh body so cancellation and reads stay independent.
    async () => ({
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
        },
        cancel,
      }),
      httpMetadata: { contentType: 'image/png' },
    }),
  )
  const streamBucket = { get }
  const env: CoreEnvironment = {
    DB: database.db,
    KV: inMemoryKV(),
    OAUTH_KV: inMemoryKV(),
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The R2 test double supplies only the observed stream operations so each GET has its own cancellable body.
    R2: streamBucket as unknown as R2Bucket,
  }
  const actor: CoreActor = {
    requestUrl: 'https://api.test/api/workspaces/workspace/brand/logo',
    method: 'GET',
    verifiedOauthGrant: {
      userId: 'u',
      email: 'u@example.test',
      name: 'User',
      workspaceId: 'w',
      scopes: ['projektor:read'],
    },
  }
  const request = (method = 'GET'): Request<unknown, CfProperties> =>
    new Request('https://core.internal/workspace-logo?workspaceId=w', {
      method,
      headers: { [CORE_ACTOR_HEADER]: JSON.stringify(actor) },
    })
  return { ...database, env, get, cancel, bytes, request }
}

describe('covers API Core binary workspace logos', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('streams bytes without buffering and propagates consumer cancellation', async () => {
    const testFixture = fixture()
    const response = await handleApiBinaryRequest(testFixture.request(), testFixture.env)
    assert.exists(response)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    const { body } = response
    assert.exists(body)
    const reader = body.getReader()
    const result = await reader.read()
    expect(result.value).toStrictEqual(testFixture.bytes)
    await reader.cancel('consumer canceled')
    expect(testFixture.cancel).toHaveBeenCalledWith('consumer canceled')
  })

  test('releases the R2 body on HEAD without reading it', async () => {
    const testFixture = fixture()
    const response = await handleApiBinaryRequest(testFixture.request('HEAD'), testFixture.env)
    expect(response?.status).toBe(200)
    expect(response?.body).toBeNull()
    expect(testFixture.cancel).toHaveBeenCalledOnce()
  })

  test('checks current membership before accessing R2', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec("DELETE FROM workspace_members WHERE workspace_id='w'")
    const response = await handleApiBinaryRequest(testFixture.request(), testFixture.env)
    expect(response?.status).toBe(403)
    expect(testFixture.get).not.toHaveBeenCalled()
  })
})
