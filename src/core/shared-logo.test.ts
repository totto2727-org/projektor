import { Iterable } from 'effect'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import { createShareToken } from '#commands/share.ts'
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
  request: (method?: string) => Request<unknown, CfProperties>
  get: () => Promise<Pick<R2ObjectBody, 'body' | 'arrayBuffer' | 'httpMetadata'>>
  buffer: () => never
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
  const cancel = vi.fn<(reason?: unknown) => void>()
  const buffer = vi.fn<() => never>(() => assert.fail('Logo transfer must not buffer bytes'))
  // oxlint-disable-next-line typescript/require-await -- R2 get returns a Promise and each call must allocate a fresh body so cancellation and reads stay independent.
  const get = vi.fn<() => Promise<Pick<R2ObjectBody, 'body' | 'arrayBuffer' | 'httpMetadata'>>>(async () => ({
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
      },
      cancel,
    }),
    arrayBuffer: buffer,
    httpMetadata: { contentType: 'image/png' },
  }))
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
  const { token } = await createShareToken(
    { db: env.DB, kv: env.KV, r2: env.R2, workspaceId: 'w', userId: 'u', role: 'owner' },
    'i',
  )
  const request = (method = 'GET'): Request<unknown, CfProperties> =>
    new Request(`https://core.internal/share-logo/${token}`, { method })
  return { ...database, env, request, bytes, get, cancel, buffer }
}

describe('core shared logo binary delivery', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('streams the exact body and forwards cancellation without buffering', async () => {
    const testFixture = await fixture()
    const response = await handleSharedLogoRequest(testFixture.request(), testFixture.env)
    assert.exists(response)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    const { body } = response
    assert.exists(body)
    const reader = body.getReader()
    const result = await reader.read()
    expect(result.value).toStrictEqual(testFixture.bytes)
    await reader.cancel('disconnected')
    expect(testFixture.cancel).toHaveBeenCalledWith('disconnected')
    expect(testFixture.buffer).not.toHaveBeenCalled()
  })

  test('rechecks the share creator membership before touching storage', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec('DELETE FROM workspace_members')
    const resolvedValue = await handleSharedLogoRequest(testFixture.request(), testFixture.env)
    expect(resolvedValue?.status).toBe(404)
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('closes the authorized logo stream on HEAD without buffering it', async () => {
    const testFixture = await fixture()
    const response = await handleSharedLogoRequest(testFixture.request('HEAD'), testFixture.env)
    expect(response?.status).toBe(200)
    expect(response?.body).toBeNull()
    expect(testFixture.cancel).toHaveBeenCalledOnce()
    expect(testFixture.buffer).not.toHaveBeenCalled()
  })

  test('refuses revoked or archived share sources and unsupported methods', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec('UPDATE projects SET archived_at = 2')
    const result = await handleSharedLogoRequest(testFixture.request(), testFixture.env)
    expect(result?.status).toBe(404)
    const resolvedValue = await handleSharedLogoRequest(testFixture.request('POST'), testFixture.env)
    expect(resolvedValue?.status).toBe(405)
    await expect(
      handleSharedLogoRequest(new Request('https://core.internal/unrelated'), testFixture.env),
    ).resolves.toBeUndefined()
    expect(testFixture.get).not.toHaveBeenCalled()
  })
})
