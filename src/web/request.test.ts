import { Iterable, Effect, Result } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import { afterEach, describe, expect, test } from 'vite-plus/test'

import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { getRouteParams, isWebEnvironment, makeRequestServices, RequestServices } from './request.ts'
import type { PreparedView } from './request.ts'
import { ApiError } from './server/server-context.ts'
import { testEnvironment } from './server/test/resources.ts'
import { createTestDatabase } from './test/database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []
const fixture = function fixture(): ReturnType<typeof createTestDatabase> {
  resetAuthCachesForTests()
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES
      ('first','first@example.test','First',1), ('second','second@example.test','Second',1);
    INSERT INTO workspaces(id,name,slug,created_at) VALUES ('w','Before','alpha',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES ('w','first','owner',1);
  `)
  return database
}
const incoming = (): Request<unknown, CfProperties> => new Request('https://front.example.test/')

describe('request-scoped native services', () => {
  afterEach(() => {
    resetAuthCachesForTests()
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('requires a native Core fetch capability and valid browser-only configuration', () => {
    expect(isWebEnvironment({ CORE: { fetch: async () => new Response() }, ENVIRONMENT: 'production' })).toBe(true)
    expect(isWebEnvironment({ CORE: {}, ENVIRONMENT: 'production' })).toBe(false)
    expect(isWebEnvironment({ CORE: { fetch: async () => new Response() }, ENVIRONMENT: 'invalid' })).toBe(false)
    expect(
      isWebEnvironment({ CORE: { fetch: async () => new Response() }, ENVIRONMENT: 'production', BRAND_NAME: 42 }),
    ).toBe(false)
    // oxlint-disable-next-line unicorn/no-null -- Boundary validation must reject a null environment.
    expect(isWebEnvironment(null)).toBe(false)
  })

  test('reads matched framework parameters without another URL parser', async () => {
    const params = { projectSlug: 'already%decoded', issueNumber: '12' }
    const result = await runTestEffect(
      getRouteParams.pipe(
        Effect.provideService(HttpRouter.RouteContext, {
          params,
          route: HttpRouter.route(
            'GET',
            '/projects/:projectSlug/issues/:issueNumber/:titleSlug',
            HttpServerResponse.empty(),
          ),
        }),
      ),
    )
    expect(result).toBe(params)
    await expect(runTestEffect(getRouteParams)).resolves.toStrictEqual({})
  })

  test('keeps request-local cache key classes out of native browserScope arguments', async () => {
    expect.hasAssertions()
    const database = fixture()
    const env = testEnvironment(database.db, 'first@example.test')
    const original = env.CORE.browserScope
    let checked = false
    env.CORE.browserScope = (request, options = {}) => {
      expect(Object.getPrototypeOf(options)).toBe(Object.prototype)
      expect(Object.keys(options).toSorted()).toStrictEqual([
        'projectHint',
        'requireProject',
        'requireWorkspace',
        'workspaceHint',
      ])
      checked = true
      return original(request, options)
    }
    const services = await runTestEffect(makeRequestServices(incoming(), env))
    await expect(
      runTestEffect(services.scope({ workspaceHint: 'alpha', requireWorkspace: true })),
    ).resolves.toMatchObject({ selection: { kind: 'workspace' } })
    expect(checked).toBe(true)
  })

  test('shares concurrent work only inside one verified identity request', async () => {
    const database = fixture()
    const result = await runTestEffect(
      Effect.gen(function* () {
        const first = yield* makeRequestServices(incoming(), testEnvironment(database.db, 'first@example.test'))
        const second = yield* makeRequestServices(incoming(), testEnvironment(database.db, 'second@example.test'))
        const [firstScope, repeated, secondScope] = yield* Effect.all([first.scope(), first.scope(), second.scope()], {
          concurrency: 3,
        })
        return { a: firstScope, repeated, b: secondScope, first }
      }),
    )
    expect(result.a).toBe(result.repeated)
    expect(result.a.user.id).toBe('first')
    expect(result.b.user.id).toBe('second')
    expect(result.a.workspaces.map((workspace) => workspace.slug)).toStrictEqual(['alpha'])
    expect(result.b.workspaces).toStrictEqual([])
    expect(result.a.auth).toStrictEqual({ kind: 'human', method: 'dev' })
    expect(result.first).not.toHaveProperty('api')
    expect(result.first).not.toHaveProperty('db')
  })

  test('invalidates only request-owned scope state and reloads authoritative database memberships', async () => {
    const database = fixture()
    const actual = await runTestEffect(
      Effect.gen(function* () {
        const env = testEnvironment(database.db, 'first@example.test')
        const services = yield* makeRequestServices(incoming(), env)
        const other = yield* makeRequestServices(incoming(), env)
        const first = yield* services.scope()
        const independent = yield* other.scope()
        database.sqlite.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run('After', 'w')
        const cached = yield* services.scope()
        yield* services.invalidate
        const refreshed = yield* services.scope()
        const otherCached = yield* other.scope()
        return { first, cached, refreshed, independent, otherCached }
      }),
    )
    expect(actual.cached).toBe(actual.first)
    expect(actual.first.workspaces[0].name).toBe('Before')
    expect(actual.refreshed.workspaces[0].name).toBe('After')
    expect(actual.otherCached).toBe(actual.independent)
    expect(actual.otherCached.workspaces[0].name).toBe('Before')
  })

  test('retries failed authentication instead of caching failure permanently', async () => {
    const database = fixture()
    const env = testEnvironment(database.db, 'first@example.test', { ENVIRONMENT: 'production' })
    const actual = await runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(incoming(), env)
        const first = yield* services.scope().pipe(Effect.result)
        env.ENVIRONMENT = 'development'
        const recovered = yield* services.scope()
        return { first, recovered }
      }),
    )
    expect(actual.first).toHaveProperty('_tag', 'Failure')
    expect(actual.first).toHaveProperty('failure._tag', 'ApiError')
    expect(actual.first).toMatchObject({ failure: { status: 401 } })
    expect(actual.recovered.user.id).toBe('first')
  })

  test('invalidates prepared views explicitly, including concurrent work', async () => {
    const database = fixture()
    let renders = 0
    const actual = await runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(incoming(), testEnvironment(database.db))
        const view: PreparedView = Effect.gen(function* () {
          const current = yield* RequestServices
          const { pathname } = current.url
          renders += 1
          return `${pathname}:${renders}`
        })
        const prepare = services.prepare(view).pipe(Effect.provideService(RequestServices, services))
        const [prepared, cached] = yield* Effect.all([prepare, prepare], { concurrency: 2 })
        yield* services.invalidate
        const refreshed = yield* prepare
        return { a: prepared, cached, refreshed }
      }),
    )
    expect(actual.a).toBe(actual.cached)
    expect(actual.refreshed).not.toBe(actual.a)
    expect(renders).toBe(2)
  })

  test('does not permanently cache a failed pre-stream render', async () => {
    const database = fixture()
    let attempts = 0
    const actual = await runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(incoming(), testEnvironment(database.db))
        const view: PreparedView = Effect.suspend(() => {
          attempts += 1
          return attempts === 1
            ? Effect.fail(new ApiError('request', 500, 'Temporarily unavailable.'))
            : Effect.succeed('Recovered')
        })
        const prepare = services.prepare(view).pipe(Effect.provideService(RequestServices, services))
        const first = yield* prepare.pipe(Effect.result)
        const second = yield* prepare
        return { first, second }
      }),
    )
    expect(Result.isFailure(actual.first)).toBe(true)
    expect(actual.second).toBe('Recovered')
    expect(attempts).toBe(2)
  })
})
