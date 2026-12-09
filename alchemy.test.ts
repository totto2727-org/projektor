import { CloudflareEnvironment, Providers } from '@alchemy.run/cloudflare'
import { Credentials } from '@distilled.cloud/cloudflare/Credentials'
import { assert, describe, expect, test } from '@effect/vitest'
import { Stack } from 'alchemy'
import { AdoptPolicy } from 'alchemy/AdoptPolicy'
import { dedupeBindings, diffBindings } from 'alchemy/Diff'
import * as Output from 'alchemy/Output'
import * as Provider from 'alchemy/Provider'
import { Data, Iterable, Predicate, ConfigProvider, Context, Effect, Redacted, Array } from 'effect'
import { HttpClient } from 'effect/http'

import { runNodeTestEffect } from '#tests/run-node-effect.ts'

import { workers } from './alchemy.run'
import { WorkerResources } from './alchemy.ts'
import FrontendEntrypoint from './src/web/worker.ts'
import { LocalLayer, ProductionLayer, localDevelopment } from './worker-environment.ts'
import type { EnvironmentLayer } from './worker-environment.ts'
import { deployment } from './worker-graph.ts'
import CoreEntrypoint from './workers/core.ts'

const DeploymentIsolationError = Data.TaggedError('DeploymentIsolationError')<Readonly<{ message: string }>>

const forbiddenCredentials = Effect.die(
  new DeploymentIsolationError({ message: 'Registration resolved Cloudflare credentials' }),
)
const offlineClient = HttpClient.make(() =>
  Effect.die(new DeploymentIsolationError({ message: 'Registration called a cloud API' })),
)
const unregisteredStack = (stage: string): Stack['Service'] => ({
  name: 'projektor',
  stage,
  // oxlint-disable-next-line rules/no-empty-object -- Alchemy Stack requires its mutable resource registry before any registration.
  resources: {},
  // oxlint-disable-next-line rules/no-empty-object -- Alchemy Stack requires its mutable binding registry before any registration.
  bindings: {},
  // oxlint-disable-next-line rules/no-empty-object -- Alchemy Stack requires its mutable action registry before any registration.
  actions: {},
})
const register = async function register(
  local: boolean,
  options?: {
    includeSecret?: boolean
    environmentLayer?: EnvironmentLayer
    extraConfig?: Record<string, string>
    accountId?: string
  },
): Promise<Effect.Success<typeof WorkerResources> & { stack: Stack['Service'] }> {
  const stack = unregisteredStack(local ? 'dev' : 'production')
  const environmentLayer = options?.environmentLayer
  const requiredConfig: Record<string, string> = { ALCHEMY_DEV: local ? 'true' : 'false' }
  if (options?.includeSecret ?? true) {
    requiredConfig.JWT_SECRET = 'test-existing-production-value'
  }
  const registration = environmentLayer
    ? // oxlint-disable-next-line rules/no-effect-provide -- Exercise an explicit environment override instead of the default stack layer.
      WorkerResources.pipe(Effect.provide(environmentLayer))
    : workers
  const config = ConfigProvider.fromUnknown({ ...requiredConfig, ...options?.extraConfig })
  const environment = Effect.succeed({
    type: 'apiToken' as const,
    apiToken: Redacted.make('unused-test-only-token'),
    accountId: options?.accountId ?? deployment.accountId,
    source: { type: 'env' as const },
  })
  const providers = await runNodeTestEffect(Provider.collection([]))
  const services = Context.make(ConfigProvider.ConfigProvider, config).pipe(
    Context.add(Credentials, forbiddenCredentials),
    Context.add(HttpClient.HttpClient, offlineClient),
    Context.add(Stack, stack),
    Context.add(AdoptPolicy, true),
    Context.add(CloudflareEnvironment, environment),
    Context.add(Providers, providers),
  )
  // oxlint-disable-next-line rules/no-effect-provide -- Isolate stack registration from real providers, credentials, and network I/O.
  const resources = await runNodeTestEffect(Effect.provideContext(registration, services))
  return { ...resources, stack }
}

// Before deployment, entries can be concrete metadata or unresolved Alchemy Output expressions.
const concreteWorkerBindings = function concreteWorkerBindings(data: unknown): Record<PropertyKey, unknown>[] {
  assert.ok(Predicate.isObjectOrArray(data))
  const entries: unknown = Reflect.get(data, 'bindings')
  if (Predicate.isNullish(entries)) {
    return []
  }
  assert.ok(Array.isArray(entries))
  const concrete = entries.filter((entry) => !Output.isOutput(entry))
  assert.ok(concrete.every((entry) => Predicate.isObject(entry)))
  return concrete
}

const bindings = function bindings(stack: Stack['Service'], id: string): Record<PropertyKey, unknown>[] {
  return dedupeBindings(stack.bindings[id] ?? []).flatMap((entry) => concreteWorkerBindings(entry.data))
}

const expectCoreService = function expectCoreService(service: unknown): void {
  expect(Output.isOutput(service)).toBe(true)

  assert.ok(Output.isPropExpr(service))

  expect(service.identifier).toBe('workerName')

  assert.ok(Output.isResourceExpr(service.expr))

  expect(service.expr.src.LogicalId).toBe('Core')
}

const workerEnvironment = function workerEnvironment(resource: { Props: unknown }): Record<PropertyKey, unknown> {
  const props = resource.Props
  assert.ok(Predicate.hasProperty(props, 'env') && Predicate.isObject(props.env))
  return props.env
}

const productionEnvironmentExpression: unknown = expect.objectContaining({ kind: 'ApplyExpr' })

const storageNames = ['DB', 'KV', 'OAUTH_KV', 'R2']

const expectNoStorage = function expectNoStorage(stack: Stack['Service'], id: 'Api' | 'Frontend'): void {
  const resource = stack.resources[id]
  const deniedNames = id === 'Api' ? storageNames.filter((name) => name !== 'OAUTH_KV') : storageNames
  Iterable.forEach(deniedNames, (name) => {
    expect(workerEnvironment(resource)).not.toHaveProperty(name)
    expect(bindings(stack, id).some((binding) => binding.name === name)).toBe(false)
  })

  expect(
    bindings(stack, id).some((binding) => {
      const type: unknown = binding.type
      return (
        (type === 'd1' || type === 'kv_namespace' || type === 'r2_bucket') &&
        !(id === 'Api' && binding.type === 'kv_namespace' && binding.name === 'OAUTH_KV')
      )
    }),
  ).toBe(false)
}

const captureRuntime = async function captureRuntime<E>(
  entrypoint: Effect.Effect<void, E, Providers>,
  local: boolean,
): Promise<{ stack: Stack['Service']; reads: string[]; coreEnv: unknown }> {
  const stack = unregisteredStack('testhost')
  const reads: string[] = []
  const provider = ConfigProvider.make((path) => {
    const key = path.join('.')
    reads.push(key)
    if (key === 'ALCHEMY_PHASE') {
      return Effect.succeed(ConfigProvider.makeValue('runtime'))
    }
    if (key === 'ALCHEMY_DEV') {
      return Effect.succeed(ConfigProvider.makeValue(String(local)))
    }
    return Effect.die(new DeploymentIsolationError({ message: `Runtime read deployment input ${key}` }))
  })
  const forbiddenEnvironment = Effect.die(
    new DeploymentIsolationError({ message: 'Runtime resolved deployment profile' }),
  )
  const providers = await runNodeTestEffect(Provider.collection([]))
  const services = Context.make(ConfigProvider.ConfigProvider, provider).pipe(
    Context.add(Credentials, forbiddenCredentials),
    Context.add(HttpClient.HttpClient, offlineClient),
    Context.add(Stack, stack),
    Context.add(CloudflareEnvironment, forbiddenEnvironment),
    Context.add(Providers, {
      ...providers,
      get: () => {
        throw new DeploymentIsolationError({ message: 'Runtime resolved lifecycle provider' })
      },
    }),
  )
  // oxlint-disable-next-line rules/no-effect-provide -- Prove Worker runtime capture cannot access deployment settings or providers.
  await runNodeTestEffect(Effect.provideContext(entrypoint, services))
  const coreEnv = workerEnvironment(stack.resources.Core)
  return { stack, reads, coreEnv }
}

const expectRateLimiterBinding = function expectRateLimiterBinding(
  stack: Stack['Service'],
  id: string,
  scriptName: string | undefined,
): void {
  const namespaces = bindings(stack, id).filter((binding) => binding.type === 'durable_object_namespace')

  expect(namespaces).toHaveLength(1)
  expect(namespaces[0]).toMatchObject({ className: 'RateLimiter', name: 'RATE_LIMITER' })
  expect([namespaces[0].scriptName, namespaces[0].transferredFrom]).toStrictEqual([scriptName, undefined])
  expect(namespaces[0]).not.toHaveProperty('namespaceId')
  expect(bindings(stack, id).some((binding) => binding.className === 'WorkspaceHub')).toBe(false)
}

describe('private Core deployment topology', () => {
  test.each([
    { id: 'Core', entrypoint: CoreEntrypoint },
    { id: 'Frontend', entrypoint: FrontendEntrypoint },
  ])('selects the $id default export from its configured production module', async ({ id, entrypoint }) => {
    const { stack } = await register(false)
    const props: unknown = stack.resources[id].Props
    assert.ok(Predicate.hasProperty(props, 'main'))
    assert.ok(Predicate.isString(props.main))
    const module: unknown = await import(props.main)

    expect(module).toHaveProperty('default', entrypoint)
  })

  test.each([
    { local: false, ids: ['Core'] },
    { local: true, ids: ['Core'] },
  ])('captures $ids without deployment inputs (dev=$local)', async ({ local, ids }) => {
    expect.hasAssertions()

    const { stack, reads, coreEnv } = await captureRuntime(CoreEntrypoint.pipe(Effect.asVoid), local)

    expect({
      ids: Object.keys(stack.resources).toSorted(),
      actions: Object.keys(stack.actions),
      inputs: new Set(reads),
    }).toStrictEqual({ ids, actions: [], inputs: new Set(['ALCHEMY_PHASE']) })
    expect(coreEnv).not.toHaveProperty('DB')
    expect(bindings(stack, 'Core').some((binding) => binding.type === 'd1')).toBe(false)
  })

  test('rejects missing bindings without initializing a deployment runtime', async () => {
    expect.hasAssertions()

    const incompleteEnvironment = { ENVIRONMENT: 'production' }
    const invokeFetch = FrontendEntrypoint.fetch.bind(FrontendEntrypoint)
    const response: unknown = await Reflect.apply(invokeFetch, undefined, [
      new Request('https://frontend.example.test/'),
      incompleteEnvironment,
    ])
    assert.ok(response instanceof Response)

    expect({ status: response.status, policy: response.headers.get('cache-control') }).toStrictEqual({
      status: 500,
      policy: 'private, no-store',
    })
  })

  test.each([false, true])('binds both public adapters natively to the same private Core (dev=%s)', async (local) => {
    expect.hasAssertions()

    const { core, api, frontend, stack } = await register(local)

    expect(core.RemovalPolicy).toBe('retain')
    expect(core.Props).toMatchObject({
      main: './workers/core.ts',
      name: 'projektor-core',
      workersDev: { enabled: false, previewsEnabled: false },
    })

    Iterable.forEach(['domain', 'routes', 'crons', 'migrations', 'access'], (property) => {
      expect(core.Props).not.toHaveProperty(property)
    })
    Iterable.forEach(
      [
        ['Api', api],
        ['Frontend', frontend],
      ] as const,
      ([id, adapter]) => {
        expectNoStorage(stack, id)

        expect(workerEnvironment(adapter).CORE).toBe(core)

        const services = bindings(stack, id).filter((binding) => binding.type === 'service')

        expect(services).toHaveLength(1)
        expect(services[0].name).toBe('CORE')

        expectCoreService(services[0].service)

        expect(adapter.Props).not.toHaveProperty('migrations')
      },
    )
    Iterable.forEach(['JWT_SECRET', 'API', 'API_BASE'], (name) => {
      expect(frontend.Props.env).not.toHaveProperty(name)
    })

    expect(core.Props.env).not.toHaveProperty('JWT_SECRET')
  })
})

describe('registered Worker storage registration', () => {
  test('uses native D1 migrations without custom Actions and directly gates every Worker update', async () => {
    expect.hasAssertions()

    const { stack } = await register(false)

    expect(Object.keys(stack.actions)).toStrictEqual([])
    expect(stack.resources.Database.Props).toStrictEqual({ migrations: './migrations', name: 'projektor' })

    Iterable.forEach(['Core', 'Api', 'Frontend'], (id) => {
      const environment = workerEnvironment(stack.resources[id]).ENVIRONMENT
      assert.ok(Output.isOutput(environment))
      assert.ok(Output.isApplyExpr(environment))
      assert.ok(Output.isPropExpr(environment.expr))

      expect(environment.expr.identifier).toBe('migrationsHashes')

      assert.ok(Output.isResourceExpr(environment.expr.expr))

      expect(environment.expr.expr.src.LogicalId).toBe('Database')
    })
    const local = await register(true)

    expect(Object.keys(local.stack.actions)).toStrictEqual([])
  })

  test('grants business storage only to Core and shares only official OAuth protocol KV with API', async () => {
    expect.hasAssertions()

    const { core, api, stack } = await register(false)

    expect(Object.keys(stack.resources).toSorted()).toStrictEqual([
      'Api',
      'Cache',
      'Core',
      'Database',
      'Files',
      'Frontend',
      'OAuth',
    ])
    expect(core.Adopt).toBe(true)

    Iterable.forEach(
      [
        ['DB', 'Database'],
        ['KV', 'Cache'],
        ['OAUTH_KV', 'OAuth'],
        ['R2', 'Files'],
      ],
      ([name, id]) => {
        expect(workerEnvironment(core)[name]).toBe(stack.resources[id])
        expect(stack.resources[id]).toMatchObject({ Adopt: true, RemovalPolicy: 'retain' })
      },
    )

    expect(workerEnvironment(api).OAUTH_KV).toBe(stack.resources.OAuth)
    expect([stack.resources.Cache.Props, stack.resources.OAuth.Props]).toStrictEqual([
      { title: 'projektor' },
      { title: 'projektor-oauth' },
    ])
    expect(stack.resources.Files.Props).toStrictEqual({
      lifecycleRules: [
        {
          abortMultipartUploadsTransition: { condition: { maxAge: 604_800, type: 'Age' } },
          id: 'Default Multipart Abort Rule',
        },
      ],
      name: 'projektor-files',
      publicAccess: false,
    })

    Iterable.forEach(['Api', 'Frontend'] as const, (adapter) => {
      expectNoStorage(stack, adapter)
    })
  })
})

describe('registered Worker storage registration (continued)', () => {
  test('declares retained local storage once, only on Core, with local migrations', async () => {
    expect.hasAssertions()

    const { core, api, frontend, stack } = await register(true)

    expect(Object.keys(stack.resources).toSorted()).toStrictEqual([
      'Api',
      'Core',
      'Frontend',
      'LocalCache',
      'LocalDatabase',
      'LocalFiles',
      'LocalOAuth',
    ])
    expect(stack.resources.LocalDatabase.Props).toMatchObject({ migrations: './migrations', name: 'projektor-local' })

    Iterable.forEach(
      [
        ['DB', 'LocalDatabase'],
        ['KV', 'LocalCache'],
        ['OAUTH_KV', 'LocalOAuth'],
        ['R2', 'LocalFiles'],
      ],
      ([name, id]) => {
        expect(workerEnvironment(core)[name]).toBe(stack.resources[id])
        expect(stack.resources[id].Adopt).toBe(false)
        expect(stack.resources[id].RemovalPolicy).toBe('retain')
        expect(frontend.Props.env).not.toHaveProperty(name)
      },
    )

    expect(workerEnvironment(api).OAUTH_KV).toBe(stack.resources.LocalOAuth)

    Iterable.forEach(['DB', 'KV', 'R2'], (name) => {
      expect(api.Props.env).not.toHaveProperty(name)
    })

    expect([api.Adopt, core.Adopt]).toStrictEqual([false, false])
    expect(bindings(stack, 'Core').some((binding) => binding.type === 'd1')).toBe(true)
  })
})

describe('public Worker deployment policies', () => {
  test.each([false, true])('keeps the API-owned RateLimiter namespace and sole cron (dev=%s)', async (local) => {
    expect.hasAssertions()

    const { api, stack } = await register(local)

    expect(api.Props.crons).toStrictEqual(['0 3 * * *'])

    Iterable.forEach(
      [
        ['Api', undefined],
        ['Core', deployment.api.name],
        ['Frontend', deployment.api.name],
      ] as const,
      ([id, scriptName]) => {
        expectRateLimiterBinding(stack, id, scriptName)
      },
    )
    Iterable.forEach([stack.resources.Core, stack.resources.Frontend], (resource) => {
      expect(resource.Props).not.toHaveProperty('crons')
    })
  })

  test('preserves exact public identities, compatibility, adoption and external Access policies', async () => {
    expect.hasAssertions()

    const { api, frontend } = await register(false)

    expect(api.Props).toMatchObject({
      compatibility: {
        date: '2024-09-23',
        flags: ['nodejs_compat', 'global_fetch_strictly_public', 'cache_option_enabled'],
      },
      domain: { name: 'projektor-api.totto2727.dev', previews: false },
      main: './src/api/worker.ts',
      name: 'projektor',
      workersDev: { enabled: false, previewsEnabled: false },
    })
    expect(frontend.Props).toMatchObject({
      assets: { directory: 'dist/client', htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: true },
      domain: { name: 'projektor.totto2727.dev', previews: false },
      main: './src/web/worker.ts',
      name: 'projektor-frontend',
      vite: { rootDir: '.', viteEnvironments: { entry: 'worker' } },
      workersDev: { enabled: false, previewsEnabled: false },
    })

    Iterable.forEach([api, frontend], (resource) => {
      expect(resource.RemovalPolicy).toBe('retain')
      expect(resource.Adopt).toBe(true)
      expect(resource.Props).not.toHaveProperty('access')
    })

    expect(deployment).toMatchObject({
      accountId: '5643a837ef66765e7881c0831a36ebed',
      api: { origin: 'https://projektor-api.totto2727.dev' },
      frontend: { origin: 'https://projektor.totto2727.dev' },
    })
    expect(deployment.access.domain).toBe(deployment.frontend.hostname)
  })
})

describe('deployment signing secret for the API', () => {
  test('inherits the existing API signing secret without granting it to Core or Web', async () => {
    expect.hasAssertions()

    const { api, core, frontend, stack } = await register(false, { includeSecret: false })
    Iterable.forEach([api, core, frontend], (resource) => {
      expect(resource.Props.env).not.toHaveProperty('JWT_SECRET')
    })

    expect(bindings(stack, 'Api').filter((binding) => binding.name === 'JWT_SECRET')).toStrictEqual([
      { name: 'JWT_SECRET', type: 'inherit' },
    ])

    Iterable.forEach(['Core', 'Frontend'], (id) => {
      expect(bindings(stack, id).some((binding) => binding.name === 'JWT_SECRET')).toBe(false)
    })
  })

  test('accepts explicit initial API secret configuration then transitions to stable inheritance', async () => {
    const initial = await register(false)
    const secret = workerEnvironment(initial.api).JWT_SECRET
    assert.ok(Redacted.isRedacted(secret), 'Expected configured redacted secret')

    expect(Redacted.value(secret)).toBe('test-existing-production-value')
    expect(JSON.stringify(secret)).not.toContain('test-existing-production-value')

    const inherited = await register(false, { includeSecret: false })
    const repeated = await register(false, { includeSecret: false })
    const changes = diffBindings(initial.stack.bindings.Api, inherited.stack.bindings.Api)

    expect(
      changes
        .filter((entry) => entry.action !== 'delete')
        .flatMap((entry) => concreteWorkerBindings(entry.data))
        .filter((binding) => binding.name === 'JWT_SECRET'),
    ).toStrictEqual([{ name: 'JWT_SECRET', type: 'inherit' }])
    expect(changes.some((entry) => entry.action === 'delete')).toBe(true)

    const inheritedSecretBindings = inherited.stack.bindings.Api.filter((entry) => entry.sid === 'existing-jwt-secret')
    const repeatedSecretBindings = repeated.stack.bindings.Api.filter((entry) => entry.sid === 'existing-jwt-secret')

    expect(
      diffBindings(inheritedSecretBindings, repeatedSecretBindings).every((entry) => entry.action === 'noop'),
    ).toBe(true)
  })
})

describe('local development credentials', () => {
  test('uses development bypass/secret only in the local aggregate Layer', async () => {
    expect.hasAssertions()

    const local = await register(true, { includeSecret: false, extraConfig: { DEV_USER_EMAIL: 'local@example.com' } })
    Iterable.forEach([local.api, local.core, local.frontend], (resource) => {
      expect(resource.Props.env).toMatchObject({
        ADMIN_EMAILS: 'local@example.com',
        DEV_USER_EMAIL: 'local@example.com',
        ENVIRONMENT: 'development',
      })
    })
    const secret = workerEnvironment(local.api).JWT_SECRET
    assert.ok(Redacted.isRedacted(secret), 'Expected local redacted secret')

    expect(Redacted.value(secret)).toBe(localDevelopment.jwtSecret)

    const production = await register(false, {
      includeSecret: false,
      extraConfig: { DEV_USER_EMAIL: 'untrusted@example.com' },
    })
    Iterable.forEach([production.api, production.core, production.frontend], (resource) => {
      expect(resource.Props.env).toMatchObject({
        ENVIRONMENT: productionEnvironmentExpression,
        AUTO_JOIN_ROLE: 'none',
        CF_ACCESS_TEAM_DOMAIN: deployment.access.teamDomain,
        CF_ACCESS_AUDIENCE: deployment.access.audience,
      })

      Iterable.forEach(
        ['DEV_USER_EMAIL', 'BOOTSTRAP_SECRET', 'PUBLIC_READ_ONLY', 'WORKSPACE_SUBDOMAIN_ROUTING'],
        (name) => {
          expect(resource.Props.env).not.toHaveProperty(name)
        },
      )
    })
  })
})

describe('deployment environment selection', () => {
  test('selects explicit aggregate Layers without leaf-level environment branching', async () => {
    const local = await register(false, { includeSecret: false, environmentLayer: LocalLayer })

    expect(workerEnvironment(local.core).DB).toBe(local.stack.resources.LocalDatabase)
    expect(local.api.Props.env).toMatchObject({
      ENVIRONMENT: 'development',
      DEV_USER_EMAIL: localDevelopment.userEmail,
    })

    const production = await register(true, { includeSecret: false, environmentLayer: ProductionLayer })

    expect(Object.keys(production.stack.resources).toSorted()).toStrictEqual([
      'Api',
      'Cache',
      'Core',
      'Database',
      'Files',
      'Frontend',
      'OAuth',
    ])
    expect({ apiAdopt: production.api.Adopt, coreEnv: workerEnvironment(production.core) }).toMatchObject({
      apiAdopt: true,
      coreEnv: { ENVIRONMENT: productionEnvironmentExpression },
    })
    expect(workerEnvironment(production.core).DB).toBe(production.stack.resources.Database)

    expectNoStorage(production.stack, 'Api')
    expectNoStorage(production.stack, 'Frontend')
  })

  test('does not add custom account-selection gates', async () => {
    const { stack } = await register(false, { includeSecret: false, accountId: 'different-account' })

    expect(Object.keys(stack.resources).toSorted()).toStrictEqual([
      'Api',
      'Cache',
      'Core',
      'Database',
      'Files',
      'Frontend',
      'OAuth',
    ])
  })
})
