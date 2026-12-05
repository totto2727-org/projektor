import { env as nativeEnv } from 'cloudflare:workers'
import { Data, Iterable, Predicate, Schema } from 'effect'

import type NativeFixtureCore from '#tests/native-workers/core.worker.ts'
import type { ApiEnv, Env } from '#types'

type FixtureOperations = Pick<
  NativeFixtureCore,
  | 'fixtureD1'
  | 'fixtureD1Batch'
  | 'fixtureD1Exec'
  | 'fixtureKV'
  | 'fixtureR2'
  | 'fixtureSession'
  | 'fixtureLimiterCalls'
  | 'fixtureObservations'
  | 'fixtureResetObservations'
  | 'fixtureResetAuthCaches'
>
type FixtureCore = {
  [Key in keyof FixtureOperations]: (
    ...args: Parameters<FixtureOperations[Key]>
  ) => Promise<Awaited<ReturnType<FixtureOperations[Key]>>>
}

const NativeFixtureError = Data.TaggedError('NativeFixtureError')<Readonly<{ message: string }>>

const core = function core(): FixtureCore {
  // Only the native test Core entrypoint exposes these fixture operations.
  const binding: unknown = nativeEnv.CORE
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The Workers project binds CORE to the test entrypoint with these additional RPC methods.
  return binding as FixtureCore
}

const originalCore = core()
const settings: {
  overrides: Readonly<Record<string, string | null>>
  snapshot: Record<string, string | null>
} = { overrides: {}, snapshot: {} }

const isOptionalSetting = Schema.is(Schema.UndefinedOr(Schema.String))

const synchronizeConfiguration = function synchronizeConfiguration(): void {
  const configuration: Record<string, string | null> = {}
  Iterable.forEach(Object.entries(nativeEnv), ([key, value]: [string, unknown]) => {
    if (key !== 'CORE_FIXTURE_CONFIGURATION' && isOptionalSetting(value)) {
      // oxlint-disable-next-line unicorn/no-null -- Core fixture configuration uses a JSON null override to clear this binding across RPC.
      configuration[key] = value ?? null
    }
  })
  settings.snapshot = {
    ...configuration,
    FIXTURE_LIMITER_MODE: nativeEnv.RATE_LIMITER ? 'native' : 'absent',
    ...settings.overrides,
  }
  const serialized = JSON.stringify(settings.snapshot)
  if (
    !Reflect.set(nativeEnv, 'CORE_FIXTURE_CONFIGURATION', serialized) ||
    Reflect.get(nativeEnv, 'CORE_FIXTURE_CONFIGURATION') !== serialized
  ) {
    throw new NativeFixtureError({ message: 'The native API fixture configuration binding is not writable' })
  }
}

/**
 * Explicit failure modes survive subsequent ordinary scalar fixture mutations.
 *
 * @param {Readonly<Record<string, string | null>>} overrides - The overrides to apply to the Core fixture configuration.
 */
export const configureCore = async function configureCore(
  overrides: Readonly<Record<string, string | null>> = {},
): Promise<void> {
  settings.overrides = { ...overrides }
  synchronizeConfiguration()
  await originalCore.fixtureSession(settings.snapshot)
}

/*
 * Direct test calls run in the driver's context. Resolve their native session at
 * dispatch, never retain an I/O capability created by an earlier test invocation.
 */
const directCore = new Proxy(
  {},
  {
    get(_target, key): unknown {
      if (key === 'then') {
        return undefined
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const session = await originalCore.fixtureSession({ ...settings.snapshot })
        const method: unknown = Reflect.get(session, key)
        if (!Predicate.isFunction(method)) {
          // oxlint-disable-next-line rules/require-tagged-error -- Calling an unavailable method on this RPC proxy must reject with the native TypeError.
          throw new TypeError(`Missing native fixture method: ${String(key)}`)
        }
        return Reflect.apply(method, session, args)
      }
    },
  },
)

export const resetCoreAuthCaches = async function resetCoreAuthCaches(): Promise<void> {
  await originalCore.fixtureResetAuthCaches()
}

export const resetCoreObservations = async function resetCoreObservations(): Promise<void> {
  await originalCore.fixtureResetObservations(nativeEnv.RATE_LIMIT_TEST_EPOCH ?? '')
}

export const createCoreFixtureSession = async function createCoreFixtureSession(
  overrides: Readonly<Record<string, string | null>>,
): ReturnType<typeof originalCore.fixtureSession> {
  return originalCore.fixtureSession({ ...settings.snapshot, ...overrides })
}

export const getCoreObservations = async function getCoreObservations(
  epoch = nativeEnv.RATE_LIMIT_TEST_EPOCH ?? '',
): ReturnType<typeof originalCore.fixtureObservations> {
  return originalCore.fixtureObservations(epoch)
}

export const getCoreLimiterCalls = async function getCoreLimiterCalls(): Promise<number> {
  return originalCore.fixtureLimiterCalls(nativeEnv.RATE_LIMIT_TEST_EPOCH ?? '')
}

class FixturePreparedStatement {
  public sql: string
  public params: unknown[]

  public constructor(sql: string, params: unknown[] = []) {
    this.sql = sql
    this.params = params
  }

  public bind(...params: unknown[]): FixturePreparedStatement {
    return new FixturePreparedStatement(this.sql, params)
  }

  public async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Native D1 RPC erases the caller-supplied row type when it serializes this query result.
    return core().fixtureD1({ sql: this.sql, params: this.params, method: 'all' }) as Promise<D1Result<T>>
  }

  public async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Native D1 RPC erases the caller-supplied row type when it serializes this query result.
    return core().fixtureD1({ sql: this.sql, params: this.params, method: 'run' }) as Promise<D1Result<T>>
  }

  public async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Native D1 RPC erases the caller-supplied row type when it serializes this query result.
    return core().fixtureD1({ sql: this.sql, params: this.params, method: 'first', column }) as Promise<T | null>
  }

  public async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Native D1 RPC erases the caller-supplied row type when it serializes this query result.
    return core().fixtureD1({ sql: this.sql, params: this.params, method: 'raw', options }) as Promise<T[]>
  }
}

const db = {
  prepare(sql: string) {
    return new FixturePreparedStatement(sql)
  },
  async batch(statements: FixturePreparedStatement[]) {
    return core().fixtureD1Batch(statements.map(({ sql, params }) => ({ sql, params })))
  },
  async exec(sql: string) {
    return core().fixtureD1Exec(sql)
  },
  withSession(): never {
    throw new NativeFixtureError({ message: 'Fixture D1 sessions are not supported' })
  },
  // oxlint-disable-next-line typescript/require-await -- D1 dump must reject its promise even though this native fixture does not implement database dumps.
  async dump(): Promise<ArrayBuffer> {
    throw new NativeFixtureError({ message: 'Fixture D1 dump is not supported' })
  },
}

type FixtureKVOperation = (...args: unknown[]) => ReturnType<FixtureCore['fixtureKV']>
const fixtureKV = function fixtureKV(
  namespace: 'KV' | 'OAUTH_KV',
): Record<'get' | 'getWithMetadata' | 'put' | 'delete' | 'list', FixtureKVOperation> {
  return {
    get: async (...args: unknown[]) => core().fixtureKV(namespace, 'get', args),
    getWithMetadata: async (...args: unknown[]) => core().fixtureKV(namespace, 'getWithMetadata', args),
    put: async (...args: unknown[]) => core().fixtureKV(namespace, 'put', args),
    delete: async (...args: unknown[]) => core().fixtureKV(namespace, 'delete', args),
    list: async (...args: unknown[]) => core().fixtureKV(namespace, 'list', args),
  }
}

const r2Object = function r2Object(value: unknown): unknown {
  if (!Predicate.isObjectKeyword(value) || Predicate.isFunction(value)) {
    return value
  }
  const metadata: unknown = Reflect.get(value, 'httpMetadata')
  const object = {
    ...value,
    writeHttpMetadata(headers: Headers) {
      const names: Record<string, string> = {
        cacheControl: 'cache-control',
        cacheExpiry: 'expires',
        contentDisposition: 'content-disposition',
        contentEncoding: 'content-encoding',
        contentLanguage: 'content-language',
        contentType: 'content-type',
      }
      Iterable.forEach(Object.entries(Predicate.isObjectKeyword(metadata) ? metadata : {}), ([key, entry]): void => {
        if (Predicate.isString(entry)) {
          headers.set(names[key] ?? key, entry)
        } else if (entry instanceof Date) {
          headers.set(names[key] ?? key, entry.toUTCString())
        }
      })
    },
  }
  const body: unknown = Reflect.get(value, 'body')
  if (!(body instanceof ReadableStream)) {
    return object
  }
  const response = new Response(body)
  return {
    ...object,
    get bodyUsed() {
      return response.bodyUsed
    },
    arrayBuffer: response.arrayBuffer.bind(response),
    text: response.text.bind(response),
    json: response.json.bind(response),
    blob: response.blob.bind(response),
  }
}

const r2 = {
  get: async (...args: unknown[]) => r2Object(await core().fixtureR2('get', args)),
  head: async (...args: unknown[]) => r2Object(await core().fixtureR2('head', args)),
  put: async (...args: unknown[]) => r2Object(await core().fixtureR2('put', args)),
  delete: async (...args: unknown[]) => core().fixtureR2('delete', args),
  list: async (...args: unknown[]) => core().fixtureR2('list', args),
}

const fixtures = { DB: db, KV: fixtureKV('KV'), R2: r2 }

/** Test-only storage access crosses native RPC to Core. Scalar settings and native
 * bindings remain on the real API environment so existing per-test overrides apply. */
export const env: Env & Pick<ApiEnv, 'CORE'> = new Proxy(nativeEnv, {
  get(target, key, receiver): unknown {
    if (key === 'DB' || key === 'KV' || key === 'R2') {
      return fixtures[key]
    }
    if (key === 'CORE') {
      return directCore
    }
    return Reflect.get(target, key, receiver)
  },
  set(target, key, value: unknown): boolean {
    const applied = Reflect.set(target, key, value)
    if (applied && key !== 'CORE_FIXTURE_CONFIGURATION' && isOptionalSetting(value)) {
      if (Predicate.isString(key)) {
        // oxlint-disable-next-line unicorn/no-null -- Core fixture configuration uses a JSON null override to clear this binding across RPC.
        settings.overrides = { ...settings.overrides, [key]: value ?? null }
      }
      synchronizeConfiguration()
    }
    return applied
  },
  deleteProperty(target, key): boolean {
    const value: unknown = Reflect.get(target, key)
    const applied = Reflect.deleteProperty(target, key)
    if (applied && Predicate.isString(key) && isOptionalSetting(value)) {
      // oxlint-disable-next-line unicorn/no-null -- Core fixture configuration uses a JSON null override to clear this binding across RPC.
      settings.overrides = { ...settings.overrides, [key]: null }
      synchronizeConfiguration()
    }
    return applied
  },
  ownKeys(target) {
    return [...new Set([...Reflect.ownKeys(target), ...Object.keys(fixtures)])]
  },
  getOwnPropertyDescriptor(target, key) {
    if (key === 'DB' || key === 'KV' || key === 'R2') {
      return { configurable: true, enumerable: true, writable: false, value: fixtures[key] }
    }
    return Reflect.getOwnPropertyDescriptor(target, key)
  },
})
