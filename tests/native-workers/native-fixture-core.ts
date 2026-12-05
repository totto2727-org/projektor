// oxlint-disable-next-line rules/no-node-imports -- The isolate-wide fetch uses each RPC’s settings and observation epoch across concurrent and nested calls.
import { AsyncLocalStorage } from 'node:async_hooks'

import { makeWorkerBridge } from 'alchemy/Cloudflare/Bridge'
import { WorkerEnvironment, WorkerExecutionContext } from 'alchemy/Cloudflare/Workers'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { Data, Iterable, Predicate, Effect, Exit, Schema } from 'effect'

import { isCoreEnvironment } from '#core/environment.ts'
import type { CoreEnvironment, CoreEnvironmentSource } from '#core/environment.ts'
import { makeCoreHandlersWithEnvironment } from '#core/worker.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { Core as CoreIdentity } from '#worker-identities'

const NativeFixtureError = Data.TaggedError('NativeFixtureError')<Readonly<{ message: string }>>

const fixtureRequest = new AsyncLocalStorage<unknown>()
const nativeFetch = globalThis.fetch

const isFixtureSetting = Schema.is(Schema.NullOr(Schema.String))

const configuration = function configuration(props: unknown): Record<string, string | undefined> {
  if (!Predicate.isObject(props)) {
    // oxlint-disable-next-line rules/require-tagged-error -- The RPC configuration parser rejects a non-object with TypeError.
    throw new TypeError('Invalid native fixture configuration')
  }
  const result: Record<string, string | undefined> = {}
  Iterable.forEach(Object.entries(props), ([key, value]) => {
    if (!isFixtureSetting(value)) {
      throw new NativeFixtureError({ message: `Invalid fixture configuration: ${key}` })
    }
    if (key === 'FIXTURE_LIMITER_MODE') {
      return
    }
    if (['DB', 'KV', 'OAUTH_KV', 'R2', 'CORE', 'RATE_LIMITER', 'WORKSPACE_HUB', 'JWT_SECRET'].includes(key)) {
      return
    }
    result[key] = value ?? undefined
  })
  return result
}
const fixtureRequestUrl = function fixtureRequestUrl(input: string | URL | Request): string {
  if (Predicate.isString(input)) {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

export interface FixtureObservations {
  authenticateCalls: number
  jwksFetches: string[]
  authCacheGets: string[]
  authCachePuts: string[]
  cacheDeletes: string[]
  broadcasts: { url: string; body: string }[]
}

const observations = new Map<string, FixtureObservations>()
const observationFor = function observationFor(props: unknown): FixtureObservations {
  const epoch = configuration(props ?? {}).RATE_LIMIT_TEST_EPOCH ?? ''
  const existing = observations.get(epoch)
  if (existing) {
    return existing
  }
  const observation: FixtureObservations = {
    authenticateCalls: 0,
    jwksFetches: [],
    authCacheGets: [],
    authCachePuts: [],
    cacheDeletes: [],
    broadcasts: [],
  }
  observations.set(epoch, observation)
  return observation
}

/*
 * Installed once in this test-only artifact. Async-local invocation settings,
 * rather than mutable global policy, select a fixture for the real HTTP client.
 */
globalThis.fetch = async (input, init) => {
  const props = fixtureRequest.getStore()
  const settings = configuration(props ?? {})
  const url = fixtureRequestUrl(input)
  if (
    url === `https://${settings.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs` &&
    (Predicate.isNotNullish(settings.FIXTURE_JWKS_BODY) || Predicate.isNotNullish(settings.FIXTURE_JWKS_MODE))
  ) {
    observationFor(props).jwksFetches.push(url)
    if (settings.FIXTURE_JWKS_MODE === 'reject') {
      throw new NativeFixtureError({ message: 'Fixture JWKS transport unavailable' })
    }
    return new Response(settings.FIXTURE_JWKS_BODY, { headers: { 'Content-Type': 'application/json' } })
  }
  return nativeFetch(input, init)
}

const withFixtureRequest = function withFixtureRequest<A, E>(
  effect: Effect.Effect<A, E, WorkerEnvironment | WorkerExecutionContext>,
): Effect.Effect<A, E, WorkerEnvironment | WorkerExecutionContext> {
  return Effect.gen(function* () {
    const env = yield* WorkerEnvironment
    const context = yield* WorkerExecutionContext
    const exit = yield* Effect.promise(async (signal) =>
      fixtureRequest.run(context.raw.props, async () =>
        // oxlint-disable-next-line rules/no-effect-runtime-run -- Run the invocation under its native AsyncLocalStorage context and forward its cancellation signal.
        Effect.runPromiseExit(
          effect.pipe(
            Effect.provideService(WorkerEnvironment, env),
            Effect.provideService(WorkerExecutionContext, context),
          ),
          { signal },
        ),
      ),
    )
    return yield* Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause)
  })
}

export type FixtureStatement = Readonly<{ sql: string; params: unknown[] }>

export type FixtureQuery = FixtureStatement &
  Readonly<{
    method: 'all' | 'run' | 'first' | 'raw'
    column?: string
    options?: Readonly<{ columnNames?: boolean }>
  }>

export type FixtureConfiguration = Readonly<Record<string, string | null>>

export type FixtureLimiterMode = 'native' | 'absent' | 'reject' | 'hang'

const matches = (name: string, prefix: string | undefined): boolean =>
  Predicate.isNotNullish(prefix) && (name === prefix || name.startsWith(`${prefix}:`))

const instrumentEnvironment = function instrumentEnvironment(env: CoreEnvironment, props: unknown): CoreEnvironment {
  const observation = observationFor(props)
  const settings = configuration(props ?? {})
  const rejectDelete = settings.FIXTURE_CACHE_DELETE_MODE === 'reject'
  return {
    ...env,
    KV: new Proxy(env.KV, {
      get(target, key): unknown {
        if (key === 'get') {
          return (...args: unknown[]): unknown => {
            const [name] = args
            if (Predicate.isString(name)) {
              observation.authCacheGets.push(name)
              if (matches(name, settings.FIXTURE_AUTH_KV_GET_FAILURE)) {
                return Promise.reject(new NativeFixtureError({ message: 'Fixture auth KV read unavailable' }))
              }
            }
            const get: unknown = Reflect.get(target, 'get')
            if (!Predicate.isFunction(get)) {
              // oxlint-disable-next-line rules/require-tagged-error -- A malformed native KV proxy must surface a missing method as TypeError.
              throw new TypeError('Missing native KV get')
            }
            return Reflect.apply(get, target, args)
          }
        }
        if (key === 'put') {
          return async (...args: Parameters<typeof target.put>) => {
            observation.authCachePuts.push(args[0])
            if (matches(args[0], settings.FIXTURE_AUTH_KV_PUT_FAILURE)) {
              throw new NativeFixtureError({ message: 'Fixture auth KV write unavailable' })
            }
            return target.put(...args)
          }
        }
        if (key === 'delete') {
          return async (name: string) => {
            observation.cacheDeletes.push(name)
            if (rejectDelete) {
              throw new NativeFixtureError({ message: '10048: your account has reached the free usage limit' })
            }
            return target.delete(name)
          }
        }
        const value: unknown = Reflect.get(target, key)
        return Predicate.isFunction(value) ? value.bind(target) : value
      },
    }),
    WORKSPACE_HUB:
      env.WORKSPACE_HUB &&
      new Proxy(env.WORKSPACE_HUB, {
        get(target, key): unknown {
          if (key === 'get') {
            return (...args: Parameters<typeof target.get>) => {
              const stub = target.get(...args)
              return new Proxy(stub, {
                get(inner, member): unknown {
                  if (member === 'fetch') {
                    return async (...fetchArgs: Parameters<typeof inner.fetch>) => {
                      const request = new Request(...fetchArgs)
                      observation.broadcasts.push({ url: request.url, body: await request.clone().text() })
                      return inner.fetch(request)
                    }
                  }
                  const value: unknown = Reflect.get(inner, member)
                  return Predicate.isFunction(value) ? value.bind(inner) : value
                },
              })
            }
          }
          const value: unknown = Reflect.get(target, key)
          return Predicate.isFunction(value) ? value.bind(target) : value
        },
      }),
  }
}

const INITIAL_LIMITER_CALLS = 0
const CALL_INCREMENT = 1
const fixtureLimiterCalls = new Map<string, number>()

const fixtureLimiterNamespace = function fixtureLimiterNamespace(
  epoch: string,
  mode: 'reject' | 'hang',
): NonNullable<CoreEnvironment['RATE_LIMITER']> {
  /*
   * Only the native test artifact injects failures. The real Core policy still
   * runs, and this counter observes each actual attempt from that policy.
   */

  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({
      increment: async () => {
        fixtureLimiterCalls.set(epoch, (fixtureLimiterCalls.get(epoch) ?? INITIAL_LIMITER_CALLS) + CALL_INCREMENT)
        return mode === 'reject'
          ? Promise.reject(new NativeFixtureError({ message: 'Fixture rate limiter unavailable' }))
          : Promise.withResolvers<never>().promise
      },
    }),
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The injected limiter double implements the two namespace operations exercised by the real counter policy.
  return namespace as unknown as NonNullable<CoreEnvironment['RATE_LIMITER']>
}

const fixtureLimiterOverride = function fixtureLimiterOverride(
  mode: unknown,
  epoch: string,
): { RATE_LIMITER?: CoreEnvironment['RATE_LIMITER'] } {
  if (mode === 'absent') {
    return { RATE_LIMITER: undefined }
  }
  if (mode === 'reject' || mode === 'hang') {
    return { RATE_LIMITER: fixtureLimiterNamespace(epoch, mode) }
  }
  return {}
}

const resolveFixtureEnvironment = function resolveFixtureEnvironment(
  props: unknown,
  env: object,
): object & ReturnType<typeof fixtureLimiterOverride> {
  const settings = configuration(props ?? {})
  const mode: unknown =
    Predicate.isObjectOrArray(props) && 'FIXTURE_LIMITER_MODE' in props ? props.FIXTURE_LIMITER_MODE : undefined
  if (Predicate.isNotNullish(mode) && mode !== 'native' && mode !== 'absent' && mode !== 'reject' && mode !== 'hang') {
    throw new NativeFixtureError({ message: 'Invalid native fixture limiter mode' })
  }
  const epoch = settings.RATE_LIMIT_TEST_EPOCH ?? ''
  return { ...env, ...settings, ...fixtureLimiterOverride(mode, epoch) }
}

// Test-only composition uses the same named domain handlers and official bridge.
// Loopback props must be resolved during invocation, not from the SDK's shared build.
const fixtureEnvironmentSource: CoreEnvironmentSource = Effect.gen(function* () {
  const env = yield* WorkerEnvironment
  const context = yield* WorkerExecutionContext
  const resolved = resolveFixtureEnvironment(context.raw.props, env)
  const environment = {
    ...resolved,
    invocation: {
      waitUntil: (promise: Promise<unknown>) => {
        context.raw.waitUntil(promise)
      },
    },
  }
  if (!isCoreEnvironment(environment)) {
    return yield* Effect.die(new NativeFixtureError({ message: 'Invalid native fixture bindings' }))
  }
  return instrumentEnvironment(environment, context.raw.props)
})

const FixtureCoreLive = CoreIdentity.make(
  Effect.succeed({ name: 'projektor-native-core', main: import.meta.url }),
  makeCoreHandlersWithEnvironment(fixtureEnvironmentSource).pipe(
    Effect.map(
      (handlers) =>
        new Proxy(handlers, {
          get(target, key, receiver): unknown {
            const method: unknown = Reflect.get(target, key, receiver)
            if (key === 'fetch' || !Predicate.isFunction(method)) {
              return method
            }
            return (...args: unknown[]) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Each proxied non-fetch Core handler returns its Effect using the two invocation services supplied below.
              const invocation = Reflect.apply(method, target, args) as Effect.Effect<
                unknown,
                unknown,
                WorkerEnvironment | WorkerExecutionContext
              >
              return withFixtureRequest(
                key === 'apiAuthenticate'
                  ? Effect.sync(() => {
                      observationFor(fixtureRequest.getStore()).authenticateCalls += 1
                    }).pipe(Effect.andThen(invocation))
                  : invocation,
              )
            }
          },
        }),
    ),
  ),
)
const FixtureCore = makeWorkerBridge(WorkerEntrypoint, {
  entrypoint: CoreIdentity.pipe(Effect.provide(FixtureCoreLive)),
  stack: { name: 'projektor-native', stage: 'test' },
})

const objectMetadata = function objectMetadata(
  object: R2Object,
): Pick<
  R2Object,
  | 'key'
  | 'version'
  | 'size'
  | 'etag'
  | 'httpEtag'
  | 'uploaded'
  | 'httpMetadata'
  | 'customMetadata'
  | 'range'
  | 'storageClass'
> & { checksums: Pick<R2Object['checksums'], 'md5' | 'sha1' | 'sha256' | 'sha384' | 'sha512'> } {
  return {
    key: object.key,
    version: object.version,
    size: object.size,
    etag: object.etag,
    httpEtag: object.httpEtag,
    uploaded: object.uploaded,
    httpMetadata: object.httpMetadata,
    customMetadata: object.customMetadata,
    range: object.range,
    storageClass: object.storageClass,
    checksums: {
      md5: object.checksums.md5,
      sha1: object.checksums.sha1,
      sha256: object.checksums.sha256,
      sha384: object.checksums.sha384,
      sha512: object.checksums.sha512,
    },
  }
}

/** Only this native-test artifact exports fixture storage operations, never production Core. */
export class NativeFixtureCore extends FixtureCore {
  // oxlint-disable-next-line rules/no-readonly -- Workerd installs the inherited environment binding as read-only.
  declare public readonly env: CoreEnvironment
  public fixtureEnvironment(): {
    database: boolean
    cache: boolean
    files: boolean
    devEmail: string | null
    brandName: string | null
  } {
    return {
      database: Predicate.isFunction(Reflect.get(this.env.DB, 'prepare')),
      cache: Predicate.isFunction(Reflect.get(this.env.KV, 'get')),
      files: Predicate.isFunction(Reflect.get(this.env.R2, 'get')),
      // oxlint-disable-next-line unicorn/no-null -- The session inspection RPC includes devEmail even when unset.
      devEmail: this.env.DEV_USER_EMAIL ?? null,
      // oxlint-disable-next-line unicorn/no-null -- The session inspection RPC includes brandName even when unset.
      brandName: this.env.BRAND_NAME ?? null,
    }
  }

  public async fixtureD1(query: FixtureQuery): Promise<unknown> {
    const statement = this.env.DB.prepare(query.sql).bind(...query.params)
    switch (query.method) {
      case 'all': {
        return statement.all()
      }
      case 'run': {
        return statement.run()
      }
      case 'first': {
        return Predicate.isNullish(query.column) ? statement.first() : statement.first(query.column)
      }
      case 'raw': {
        return query.options?.columnNames === true ? statement.raw({ columnNames: true }) : statement.raw()
      }
      default: {
        return undefined
      }
    }
  }

  public async fixtureD1Batch(statements: Readonly<FixtureStatement[]>): Promise<D1Result[]> {
    return this.env.DB.batch(statements.map(({ sql, params }) => this.env.DB.prepare(sql).bind(...params)))
  }

  public async fixtureD1Exec(sql: string): Promise<D1ExecResult> {
    return this.env.DB.exec(sql)
  }

  public async fixtureKV(
    namespace: 'KV' | 'OAUTH_KV',
    method: 'get' | 'getWithMetadata' | 'put' | 'delete' | 'list',
    args: unknown[],
  ): Promise<unknown> {
    const kv = this.env[namespace]
    return await Reflect.apply(kv[method], kv, args)
  }

  public async fixtureR2(method: 'get' | 'head' | 'put' | 'delete' | 'list', args: unknown[]): Promise<unknown> {
    const bucket = this.env.R2
    if (method === 'delete') {
      return Reflect.apply(bucket[method], bucket, args)
    }
    if (method === 'list') {
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- The selected native R2 list overload returns an R2Objects page before RPC metadata projection.
      const listed: R2Objects = await Reflect.apply(bucket[method], bucket, args)
      return { ...listed, objects: listed.objects.map(objectMetadata) }
    }
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- The remaining native get, head and put overloads return object metadata, a body, or a missing object.
    const object: R2Object | R2ObjectBody | null = await Reflect.apply(bucket[method], bucket, args)
    if (!object) {
      // oxlint-disable-next-line unicorn/no-null -- Preserve the native R2 missing-object response across fixture RPC.
      return null
    }
    return {
      ...objectMetadata(object),
      ...('body' in object ? { body: object.body, bodyUsed: object.bodyUsed } : {}),
    }
  }

  /**
   * A native loopback binding keeps fixture policy request-local, without a custom RPC codec.
   *
   * @param {FixtureConfiguration} settings The storage and policy settings isolated to this fixture session.
   * @returns {Fetcher} The native session binding configured with the supplied settings.
   */
  public fixtureSession(this: Readonly<{ ctx: ExecutionContext }>, settings: FixtureConfiguration): Fetcher {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The native test entrypoint registers Session as a request-local loopback service with fixture props.
    const exports = this.ctx.exports as unknown as {
      Session: (options: { props: FixtureConfiguration }) => Fetcher
    }
    return exports.Session({ props: settings })
  }

  // oxlint-disable-next-line class-methods-use-this -- Native service bindings dispatch this fixture RPC through the WorkerEntrypoint prototype.
  public fixtureResetAuthCaches(): void {
    resetAuthCachesForTests()
  }

  // oxlint-disable-next-line class-methods-use-this -- Native service bindings dispatch this fixture RPC through the WorkerEntrypoint prototype.
  public fixtureObservations(epoch: string): FixtureObservations {
    return (
      observations.get(epoch) ?? {
        authenticateCalls: 0,
        jwksFetches: [],
        authCacheGets: [],
        authCachePuts: [],
        cacheDeletes: [],
        broadcasts: [],
      }
    )
  }

  // oxlint-disable-next-line class-methods-use-this -- Native service bindings dispatch this fixture RPC through the WorkerEntrypoint prototype.
  public fixtureResetObservations(epoch: string): void {
    observations.delete(epoch)
  }

  // oxlint-disable-next-line class-methods-use-this -- Native service bindings dispatch this fixture RPC through the WorkerEntrypoint prototype.
  public fixtureLimiterCalls(epoch: string): number {
    return fixtureLimiterCalls.get(epoch) ?? INITIAL_LIMITER_CALLS
  }
}

export const sessionEnvironment = function sessionEnvironment(props: unknown, env: CoreEnvironment): CoreEnvironment {
  const resolved = resolveFixtureEnvironment(props, env)
  if (!isCoreEnvironment(resolved)) {
    throw new NativeFixtureError({ message: 'Invalid native fixture bindings' })
  }
  return resolved
}
