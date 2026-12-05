import { Context, Effect, Predicate } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { assert, describe, expect, test } from 'vite-plus/test'

import { CollectionsApi } from '#api/routes/collections.ts'

import { seedProjectFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'

const runClient = Effect.runPromiseWith(Context.empty())

const readCollections = Effect.fn('ProjektorTest.readCollections')(
  function* (token: string) {
    const authorize = HttpClientRequest.bearerToken(token)
    const client = yield* HttpApiClient.make(CollectionsApi, {
      baseUrl: 'http://localhost',
      transformClient: HttpClient.mapRequest(authorize),
    })
    const projects = yield* client.collections.projects({ query: {} })
    const workspaces = yield* client.collections.workspaces()
    return { projects, workspaces }
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.Fetch, fetchNativeApi),
)

describe('the collection HttpApi', () => {
  test('decodes the caller’s visible workspaces and projects using the HttpApi client', async () => {
    const { projectId, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    const { projects, workspaces } = await runClient(readCollections(token))
    expect(projects.map(({ id }) => id)).toContain(projectId)
    expect(workspaces.map(({ id }) => id)).toContain(workspaceId)
  })

  test('evaluates private project validators after authentication', async () => {
    const { token } = await seedProjectFixture({ role: 'owner' })
    const url = 'http://localhost/api/projects'
    const Authorization = `Bearer ${token}`
    const first = await fetchNativeApi(url, { headers: { Authorization } })
    expect(first.status).toBe(200)
    const validator = first.headers.get('ETag')
    assert(Predicate.isString(validator))
    expect(validator).not.toBe('')

    const cached = await fetchNativeApi(url, { headers: { Authorization, 'If-None-Match': validator } })
    expect(cached.status).toBe(304)
    const denied = await fetchNativeApi(url, { headers: { 'If-None-Match': validator } })
    expect(denied.status).toBe(401)
  })
})
