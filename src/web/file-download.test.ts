import { assert, describe, expect, test, vi } from '@effect/vitest'
import { Data, Effect } from 'effect'
import { FetchHttpClient, HttpServerResponse } from 'effect/http'

import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { downloadFile } from './file-download.ts'
import { makeRequestServices, RequestServices } from './request.ts'
import { testEnvironment } from './server/test/resources.ts'
import { featureDatabase } from './test/feature-fixture.ts'
import { promiseOperation } from './test/promise-operation.ts'

class FixtureStorageFailure extends Data.TaggedError('FixtureStorageFailure')<{ message: string }> {}

const fixture = function fixture(
  contentType = 'image/png',
  filename = 'diagram.png',
): {
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
  get: ReturnType<typeof vi.fn>
  head: ReturnType<typeof vi.fn>
  consume: ReturnType<typeof vi.fn>
  bytes: Uint8Array<ArrayBuffer>
  transport: ReturnType<typeof vi.fn<typeof fetch>>
  execute: (path?: string, method?: string, headers?: HeadersInit) => Promise<Response>
  env: ReturnType<typeof testEnvironment>
} {
  const database = featureDatabase()
  database.sqlite.exec(`
    UPDATE projects SET archived_at = 2 WHERE id = 'p1';
    INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at)
      VALUES ('i1','w1','p1',1,'Issue','backlog','medium','u1',1,1);
  `)
  database.sqlite
    .prepare(`INSERT INTO attachments
    (id,workspace_id,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at)
    VALUES ('a1','w1','w1/object',?,?,4,'issue','i1','u1',1)`)
    .run(filename, contentType)
  const bytes = new Uint8Array([0, 255, 7, 128])
  const consume = vi.fn<() => Promise<ArrayBuffer>>().mockResolvedValue(bytes.buffer)
  const get = vi.fn<() => Promise<{ body: ReadableStream<Uint8Array>; arrayBuffer: typeof consume } | null>>(
    promiseOperation(() => ({ arrayBuffer: consume, body: new Blob([bytes]).stream() })),
  )
  const head = vi.fn<() => Promise<{ size: number }>>().mockResolvedValue({ size: bytes.length })
  const r2 = { get, head } as unknown as R2Bucket
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.error())
  const env = testEnvironment(database.db, 'owner@example.test', {
    R2: r2,
    DEFAULT_WORKSPACE_SLUG: 'alpha',
    AUTO_JOIN_ROLE: 'none',
  })
  const execute = async function execute(
    path = '/api/files/a1?workspace=alpha',
    method = 'GET',
    headers?: HeadersInit,
  ): Promise<Response> {
    const request = new Request(`https://front.example${path}`, { method, headers })
    const response = await runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(request, env)
        return yield* downloadFile(request).pipe(
          // oxlint-disable-next-line rules/no-effect-provide -- Run file download with the request services that point to the test's Core binding.
          Effect.provideService(RequestServices, services),
          Effect.catchTags({
            ScopeError: (error) =>
              Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: error.status })),
            ApiError: (error) =>
              Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: error.status })),
          }),
          Effect.map(HttpServerResponse.toWeb),
        )
      }).pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Observe accidental public HTTP calls while exercising direct Core file delivery.
        Effect.provideService(FetchHttpClient.Fetch, transport),
      ),
    )
    return response
  }
  return { ...database, get, head, consume, bytes, transport, execute, env }
}

describe('native Core authenticated Web file delivery', () => {
  test('delivers exact archived-owner bytes', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute()

    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toStrictEqual(testFixture.bytes)
  })

  test('opens a fresh stream for each authorized GET', async () => {
    const { execute, get, consume, bytes } = fixture()
    const [first, second] = await Promise.all([execute(), execute()])
    assert(first.body)
    await first.body.cancel('first download abandoned')

    expect(new Uint8Array(await second.arrayBuffer())).toStrictEqual(bytes)
    expect(get).toHaveBeenCalledTimes(2)
    expect(consume).not.toHaveBeenCalled()
  })

  test('uses protected browser headers and never calls the API transport', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute()

    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-disposition')).toBe('inline; filename="diagram.png"')
    expect([
      response.headers.get('cache-control'),
      response.headers.get('x-content-type-options'),
      response.headers.get('content-security-policy'),
    ]).toStrictEqual(['private, no-store', 'nosniff', "sandbox; default-src 'none'"])
    expect(testFixture.consume).not.toHaveBeenCalled()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('forces SVG download and sanitizes dangerous filename characters', async () => {
    const testFixture = fixture('image/svg+xml', 'bad\r\n"\\.svg')
    const response = await testFixture.execute()

    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="bad____.svg"')
  })

  test('returns HEAD status and no body', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute(undefined, 'HEAD')

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('')
    expect(testFixture.get).not.toHaveBeenCalled()
    expect(testFixture.head).toHaveBeenCalledOnce()
  })

  test('uses R2 metadata for HEAD without opening the body', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute(undefined, 'HEAD')

    expect(response.headers.get('content-type')).toBe('image/png')
    expect(testFixture.consume).not.toHaveBeenCalled()
  })

  test('preserves hintless file links for a verified single-workspace member', async () => {
    const testFixture = fixture()
    const result = await testFixture.execute('/api/files/a1')

    expect(result.status).toBe(200)
    expect(testFixture.get).toHaveBeenCalledOnce()
  })

  test('never guesses a workspace for a multi-workspace member or treats the file ID as a page selector', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec(
      "INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w2','u1','owner',1)",
    )
    const resolvedValue = await testFixture.execute('/api/files/a1')

    expect(resolvedValue.status).toBe(403)
    expect(testFixture.get).not.toHaveBeenCalled()

    const response = await testFixture.execute('/api/files/a1?workspace=alpha&projectId=foreign')

    expect(response.status).toBe(200)
  })
})

describe('file download authorization', () => {
  test('rejects foreign workspace, ambiguous hint and malformed identifier before R2', async () => {
    expect.assertions(5)

    const testFixture = fixture()
    await runInOrder(
      [
        ['/api/files/a1?workspace=beta', 403],
        ['/api/files/a1?workspace=alpha&workspace=beta', 400],
        ['/api/files/%ZZ?workspace=alpha', 400],
        ['/api/files/missing?workspace=alpha', 404],
      ] as const,
      async ([path, status]): Promise<void> => {
        const response = await testFixture.execute(path)

        expect(response.status).toBe(status)
      },
    )

    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('rejects a foreign attachment even for an owner and does not look up its object', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec("UPDATE attachments SET workspace_id = 'w2' WHERE id = 'a1'")
    const response = await testFixture.execute()

    expect(response.status).toBe(404)
    expect(testFixture.get).not.toHaveBeenCalled()
  })

  test('default-denies an ungranted member but permits the archived granted owner project', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec("UPDATE workspace_members SET role = 'member' WHERE workspace_id = 'w1' AND user_id = 'u1'")
    const response = await testFixture.execute()

    expect(response.status).toBe(404)
    expect(testFixture.get).not.toHaveBeenCalled()

    testFixture.sqlite.exec(`
      INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Readers',1);
      INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
      INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','viewer');
    `)
    const apiResponse = await testFixture.execute()

    expect(apiResponse.status).toBe(200)
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects bearer and invalid Access credentials rather than falling back to development auth', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute(undefined, 'GET', { authorization: 'Bearer token' })

    expect(response.status).toBe(403)

    const apiResponse = await testFixture.execute(undefined, 'GET', { cookie: 'CF_Authorization=invalid' })

    expect(apiResponse.status).toBe(401)
    expect(testFixture.get).not.toHaveBeenCalled()
  })
})

describe('file download failure responses', () => {
  test('redacts private R2 failures from GET responses', async () => {
    const testFixture = fixture()
    testFixture.get.mockRejectedValueOnce(new FixtureStorageFailure({ message: 'private R2 diagnostic' }))
    const response = await testFixture.execute()

    expect(response.status).toBe(500)
    await expect(response.text()).resolves.not.toContain('private R2 diagnostic')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('suppresses failed HEAD bodies and keeps private headers', async () => {
    const testFixture = fixture()
    const head = await testFixture.execute('/api/files/missing?workspace=alpha', 'HEAD')

    expect(head.status).toBe(404)
    await expect(head.text()).resolves.toBe('')
    expect(head.headers.get('cache-control')).toBe('private, no-store')
  })

  test('maps a missing R2 object to 404', async () => {
    const testFixture = fixture()
    // oxlint-disable-next-line unicorn/no-null -- R2 get returns null for a missing object.
    testFixture.get.mockResolvedValueOnce(null)
    const apiResponse = await testFixture.execute()

    expect(apiResponse.status).toBe(404)
  })

  test('refuses mutation verbs on the read route', async () => {
    const testFixture = fixture()
    const response = await testFixture.execute(undefined, 'POST')

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, HEAD')
  })
})
