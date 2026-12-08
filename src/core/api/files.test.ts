import { afterEach, assert, describe, expect, test } from '@effect/vitest'
import { Iterable } from 'effect'

import type { CoreActor } from '#core/authorization.ts'
import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { streamR2Fixture } from '#tests/r2-stream.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { handleApiBinaryRequest } from './files.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []
interface BinaryFixture {
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  env: CoreEnvironment
  bytes: Uint8Array
  cancel: (reason?: unknown) => void
  buffer: () => never
  request: (method?: string) => Request<unknown, CfProperties>
  upload: () => Request<unknown, CfProperties>
  get: R2Bucket['get']
}

const fixture = async function fixture(scope = 'projektor:read'): Promise<BinaryFixture> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES('u','u@example.test','User',1);
    INSERT INTO workspaces(id,name,slug,brand,created_at) VALUES('w','Workspace','workspace','{"logoR2Key":"w/brand-logo/logo"}',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('w','u','owner',1);
  `)
  const bytes = new Uint8Array([0, 255, 128, 7])
  const { bucket, get, cancel, buffer } = await streamR2Fixture({
    key: 'w/brand-logo/logo',
    bytes,
    contentType: 'image/png',
  })
  const env: CoreEnvironment = {
    DB: database.db,
    KV: inMemoryKV(),
    OAUTH_KV: inMemoryKV(),
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    R2: bucket,
  }
  const actor: CoreActor = {
    requestUrl: 'https://api.test/api/workspaces/workspace/brand/logo',
    method: 'GET',
    verifiedOauthGrant: {
      userId: 'u',
      email: 'u@example.test',
      name: 'User',
      workspaceId: 'w',
      scopes: [scope],
    },
  }
  const url = 'https://core.internal/workspace-logo?workspaceId=w'
  const headers = { [CORE_ACTOR_HEADER]: JSON.stringify(actor) }
  const request = (method = 'GET'): Request<unknown, CfProperties> => new Request(url, { method, headers })
  const upload = (): Request<unknown, CfProperties> =>
    new Request(url, { method: 'POST', headers, body: new FormData() })
  return { ...database, env, get, cancel, buffer, bytes, request, upload }
}

describe('covers API Core binary workspace logos', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('streams bytes without buffering and propagates consumer cancellation', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(handleApiBinaryRequest(testFixture.request(), testFixture.env))
    const other = await runTestEffect(handleApiBinaryRequest(testFixture.request(), testFixture.env))
    assert.exists(response)

    expect([response.status, response.headers.get('content-type')]).toStrictEqual([200, 'image/png'])

    const { body } = response
    assert.exists(body)
    const reader = body.getReader()
    const result = await reader.read()

    expect(result.value).toStrictEqual(testFixture.bytes)

    await reader.cancel('consumer canceled')

    expect(testFixture.cancel).toHaveBeenCalledWith('consumer canceled')

    assert.exists(other?.body)
    const otherReader = other.body.getReader()
    const otherResult = await otherReader.read()

    expect(otherResult.value).toStrictEqual(testFixture.bytes)

    await otherReader.cancel()

    expect(testFixture.buffer).not.toHaveBeenCalled()
  })

  test('releases the R2 body on HEAD without reading it', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(handleApiBinaryRequest(testFixture.request('HEAD'), testFixture.env))

    expect(response?.status).toBe(200)
    expect(response?.body).toBeNull()
    expect(testFixture.cancel).toHaveBeenCalledOnce()
    expect(testFixture.buffer).not.toHaveBeenCalled()
  })

  test('checks current membership before accessing R2', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec("DELETE FROM workspace_members WHERE workspace_id='w'")
    const response = await runTestEffect(handleApiBinaryRequest(testFixture.request(), testFixture.env))

    expect(response?.status).toBe(403)
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('rejects a read-only actor before parsing a logo upload', async () => {
    const testFixture = await fixture()
    const request = testFixture.upload()
    const response = await runTestEffect(handleApiBinaryRequest(request, testFixture.env))

    expect(response?.status).toBe(403)
    expect(request.bodyUsed).toBe(false)
  })

  test('rejects a non-admin member before reading the upload even with a write scope', async () => {
    const testFixture = await fixture('projektor:write')
    testFixture.sqlite.exec("UPDATE workspace_members SET role='member' WHERE workspace_id='w'")
    const request = testFixture.upload()
    const response = await runTestEffect(handleApiBinaryRequest(request, testFixture.env))

    expect(response?.status).toBe(403)
    expect(request.bodyUsed).toBe(false)
  })
})
