import { afterEach, assert, describe, expect, test } from '@effect/vitest'
import { Iterable } from 'effect'

import { streamR2Fixture } from '#tests/r2-stream.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import type { CoreActor } from './authorization.ts'
import { CORE_ACTOR_HEADER } from './contract.ts'
import type { CoreEnvironment } from './environment.ts'
import { handleCoreFileRequest } from './files.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

interface BinaryFixture {
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  env: CoreEnvironment
  bytes: Uint8Array
  cancel: (reason?: unknown) => void
  buffer: () => never
  request: (id?: string, method?: string) => Request<unknown, CfProperties>
  get: R2Bucket['get']
  head: R2Bucket['head']
}

const fixture = async function fixture(): Promise<BinaryFixture> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','member',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at,archived_at)
      VALUES ('p','w','Archived','ARC',1,1,2),('hidden','w','Hidden','HID',1,1,NULL);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g','w','Visible',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g','u','u',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g','p','member');
    INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at)
      VALUES ('i','w','p',1,'Archived owner','backlog','medium','u',1,1),('hidden','w','hidden',1,'Hidden owner','backlog','medium','u',1,1);
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at)
      VALUES ('a','w','file','w/object','image.png','image/png',4,'issue','i','u',1),
      ('secret','w','file','w/secret','secret.png','image/png',4,'issue','hidden','u',1);
  `)
  const bytes = new Uint8Array([0, 255, 128, 7])
  const { bucket, get, head, cancel, buffer } = await streamR2Fixture({
    key: 'w/object',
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
    requestUrl: 'https://api.test/mcp/w',
    method: 'POST',
    verifiedOauthGrant: {
      userId: 'u',
      email: 'u@example.test',
      name: 'User',
      workspaceId: 'w',
      scopes: ['projektor:read'],
    },
  }
  const request = (id = 'a', method = 'GET'): Request<unknown, CfProperties> =>
    new Request(`https://core.internal/files/${id}?workspaceId=w`, {
      method,
      headers: { [CORE_ACTOR_HEADER]: JSON.stringify(actor) },
    })
  return { ...database, env, request, get, head, cancel, buffer, bytes }
}

describe('core narrow same-binding binary transfer', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('streams exact binary bytes from an authorized archived owner without buffering', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(handleCoreFileRequest(testFixture.request(), testFixture.env))
    const other = await runTestEffect(handleCoreFileRequest(testFixture.request(), testFixture.env))

    expect({ status: response.status, headers: Object.fromEntries(response.headers) }).toMatchObject({
      status: 200,
      headers: { 'content-type': 'image/png', 'x-projektor-filename': 'image.png' },
    })

    const { body } = response
    assert.exists(body)
    const reader = body.getReader()
    const result = await reader.read()

    expect(result.value).toStrictEqual(testFixture.bytes)

    await reader.cancel('client canceled')

    expect(testFixture.cancel).toHaveBeenCalledWith('client canceled')

    assert.exists(other.body)
    const otherReader = other.body.getReader()
    const otherResult = await otherReader.read()

    expect(otherResult.value).toStrictEqual(testFixture.bytes)

    await otherReader.cancel()

    expect(testFixture.buffer).not.toHaveBeenCalled()
  })

  test('authorizes before any R2 read and hides ungranted owners', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(handleCoreFileRequest(testFixture.request('secret'), testFixture.env))

    expect(response.status).toBe(404)
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('rechecks current membership on every transfer', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec('DELETE FROM workspace_members')
    const resolvedValue = await runTestEffect(handleCoreFileRequest(testFixture.request(), testFixture.env))

    expect(resolvedValue.status).toBe(403)
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('uses R2 metadata rather than a body read for HEAD', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(handleCoreFileRequest(testFixture.request('a', 'HEAD'), testFixture.env))

    expect(response.status).toBe(200)
    expect(response.body).toBeNull()
    expect(testFixture.head).toHaveBeenCalledWith('w/object')
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('never becomes a generic internal HTTP proxy', async () => {
    const testFixture = await fixture()
    const response = await runTestEffect(
      handleCoreFileRequest(new Request('https://core.internal/api/issues'), testFixture.env),
    )

    expect(response.status).toBe(404)
    expect(testFixture.get).not.toHaveBeenCalled()
  })
})
