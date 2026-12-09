import { afterEach, assert, describe, expect, test, vi } from '@effect/vitest'
import { Iterable, Effect, Predicate } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'

import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { getRouteParams, isWebEnvironment, makeRequestServices } from './request.ts'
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

describe('request environment and route context', () => {
  afterEach(() => {
    resetAuthCachesForTests()
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('requires a native Core fetch capability and valid browser-only configuration', () => {
    expect(isWebEnvironment({ CORE: { fetch: globalThis.fetch }, ENVIRONMENT: 'production' })).toBe(true)
    expect(isWebEnvironment({ CORE: { fetch: 'not a function' }, ENVIRONMENT: 'production' })).toBe(false)
    expect(isWebEnvironment({ CORE: { fetch: globalThis.fetch }, ENVIRONMENT: 'invalid' })).toBe(false)
    expect(isWebEnvironment({ CORE: { fetch: globalThis.fetch }, ENVIRONMENT: 'production', BRAND_NAME: 42 })).toBe(
      false,
    )
    // oxlint-disable-next-line unicorn/no-null -- Boundary validation must reject a null environment.
    expect(isWebEnvironment(null)).toBe(false)
  })

  test('reads matched framework parameters without another URL parser', async () => {
    const params = { projectSlug: 'already%decoded', issueNumber: '12' }
    const route = HttpRouter.route(
      'GET',
      '/projects/:projectSlug/issues/:issueNumber/:titleSlug',
      HttpServerResponse.empty(),
    )
    const result = await runTestEffect(
      getRouteParams.pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Supply decoded router parameters without running the application router.
        Effect.provideService(HttpRouter.RouteContext, {
          params,
          route,
        }),
      ),
    )

    expect(result).toBe(params)
    await expect(runTestEffect(getRouteParams)).resolves.toBeUndefined()
  })
})

describe('request-local scope ownership', () => {
  afterEach(() => {
    resetAuthCachesForTests()
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('keeps request-local cache key classes out of native browserScope arguments', async () => {
    expect.hasAssertions()

    const database = fixture()
    const env = testEnvironment(database.db, 'first@example.test')
    const original = env.CORE.browserScope
    const checked = vi.fn<() => void>()
    env.CORE.browserScope = async (request, options) => {
      assert(Predicate.isNotNullish(options))

      expect(Object.getPrototypeOf(options)).toBe(Object.prototype)
      expect(Object.keys(options).toSorted()).toStrictEqual([
        'projectHint',
        'requireProject',
        'requireWorkspace',
        'workspaceHint',
      ])

      checked()
      return original(request, options)
    }
    const services = await runTestEffect(makeRequestServices(incoming(), env))

    await expect(
      runTestEffect(services.scope({ workspaceHint: 'alpha', requireWorkspace: true })),
    ).resolves.toMatchObject({ selection: { kind: 'workspace' } })
    expect(checked).toHaveBeenCalledOnce()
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

    expect(result.a).toMatchObject({
      user: { id: 'first' },
      workspaces: [{ slug: 'alpha' }],
      auth: { kind: 'human', method: 'dev' },
    })
    expect(result.a).toBe(result.repeated)
    expect(result.b).toMatchObject({ user: { id: 'second' }, workspaces: [] })
  })

  test('does not expose an API client or database through request services', async () => {
    const database = fixture()
    const services = await runTestEffect(
      makeRequestServices(incoming(), testEnvironment(database.db, 'first@example.test')),
    )

    expect(services).not.toHaveProperty('api')
    expect(services).not.toHaveProperty('db')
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
})

describe('request-scoped authorization retries', () => {
  afterEach(() => {
    resetAuthCachesForTests()
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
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
})
