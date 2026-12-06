import { Cause, Effect, Exit, Iterable, Option, Predicate, Schema, String } from 'effect'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import { ApiPrincipal } from '#contracts/api-auth.ts'
import { ApiConsentWorkspace } from '#contracts/api-public.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { RateLimitResult } from '#contracts/request-rate-limit.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { makeApiCoreHandlers } from '#core/api/operations.ts'
import type { CoreActor } from '#core/authorization.ts'
import { decodeCoreReply } from '#core/client.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'
import { createTestResources } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

vi.mock('#contracts/oauth-provider.ts', () => ({
  oauthApi: (env: { OAUTH_KV: KVNamespace }) => ({
    listUserGrants: async (userId: string) => {
      const listed = await env.OAUTH_KV.list({ prefix: `grant:${userId}:` })
      const items = await Promise.all(listed.keys.map(async (key) => env.OAUTH_KV.get(key.name, { type: 'json' })))
      return { items: items.filter((item) => Predicate.isNotNullish(item)) }
    },
    revokeGrant: async (targetGrantId: string, userId: string) => {
      await env.OAUTH_KV.delete(`grant:${userId}:${targetGrantId}`)
    },
  }),
}))

const Credential = Schema.Literals(['Anonymous', 'HumanOwner', 'HumanMember', 'TokenWorkspaceA'])
const WorkspaceTarget = Schema.Literals(['WorkspaceA', 'WorkspaceB'])
const ProjectTarget = Schema.Literals(['GrantedProject', 'HiddenProject'])
const GrantState = Schema.Literals(['Absent', 'Active', 'Revoked'])
const Outcome = Schema.Literals([
  'Init',
  'Allowed',
  'Authenticated',
  'ConsentFound',
  'ConsentMissing',
  'WorkspaceResolved',
  'ProjectResolved',
  'ProjectHiddenObfuscated',
  'GrantListed',
  'GrantRevoked',
  'RateLimited',
  'Unauthorized',
  'Forbidden',
  'NotFound',
])

const CoreAction = Schema.Union([
  Schema.Struct({ name: Schema.Literal('authenticate'), params: Schema.Struct({ cred: Credential }) }),
  Schema.Struct({
    name: Schema.Literal('consentWorkspace'),
    params: Schema.Struct({ cred: Credential, target: WorkspaceTarget, isMember: Schema.Boolean }),
  }),
  Schema.Struct({
    name: Schema.Literal('resolveWorkspace'),
    params: Schema.Struct({ cred: Credential, target: WorkspaceTarget }),
  }),
  Schema.Struct({
    name: Schema.Literal('resolveProject'),
    params: Schema.Struct({ cred: Credential, target: ProjectTarget, visibleOnly: Schema.Boolean }),
  }),
  Schema.Struct({ name: Schema.Literal('checkRateLimit'), params: Schema.Struct({ resetWindow: Schema.Boolean }) }),
  Schema.Struct({
    name: Schema.Literal('connectorGrant'),
    params: Schema.Struct({ cred: Credential, revoke: Schema.Boolean }),
  }),
])
const CoreExpect = Schema.Struct({
  rateCount: Schema.Number,
  grantState: GrantState,
  outcome: Outcome,
  lastCred: Credential,
})
const CoreStep = Schema.Struct({ action: CoreAction, expect: CoreExpect })
const CoreTrace = Schema.Struct({
  spec: Schema.Literal('CoreIngressBoundary'),
  name: Schema.String,
  steps: Schema.Array(CoreStep),
})

const decodeCoreTrace = Schema.decodeExit(Schema.fromJsonString(CoreTrace))

const rawTraces = import.meta.glob<string>('./core-boundary.traces.tmp.ndjson', {
  eager: true,
  import: 'default',
  query: '?raw',
})

const loadTraces = (): (typeof CoreTrace.Type)[] => {
  const raw = rawTraces['./core-boundary.traces.tmp.ndjson']
  assert(Predicate.isString(raw), 'Missing core-boundary.traces.tmp.ndjson')
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => String.isNonEmpty(line))
    .map((line) => {
      const exit = decodeCoreTrace(line)
      assert(Exit.isSuccess(exit), 'Invalid CoreIngressBoundary trace row')
      return exit.value
    })
}

const databases: ReturnType<typeof createTestDatabase>[] = []
const grantId = 'grant-active-1'
const grantCreatedAt = 1000
const grantExpiresAt = 4_000_000_000
const rateWindowSecs = 60
const msPerSecond = 1000
const baseNowMs = 1_800_000_000_000
const rateLimitIp = '203.0.113.42'
const initialEpoch = 1
const nextEpoch = 2
const oneGrant = 1
const ResolvedWorkspaceSchema = Schema.Struct({ id: Schema.String })
const firstIndex = 0

type CoreHandlers = ReturnType<typeof makeApiCoreHandlers<never>>

interface BoundaryFixture {
  actors: Record<typeof Credential.Type, CoreActor>
  handlersFor: (cred: typeof Credential.Type) => CoreHandlers
  rateEpoch: number
}

const zeroGrants = 0
const decodeReply = async <S extends Schema.Top & Readonly<{ DecodingServices: never }>>(
  schema: S,
  invocation: Effect.Effect<string, never, CorePlatformServices>,
): Promise<S['Type']> => runTestEffect(decodeCoreReply(schema, invocation))

const expectReplyFailure = async (
  invocation: Effect.Effect<string, never, CorePlatformServices>,
  expectedStatus: number,
): Promise<void> => {
  const exit = await runTestEffect(Effect.exit(decodeCoreReply(Schema.Unknown, invocation)))
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) {
    const error: unknown = Cause.squash(exit.cause)
    const status = Predicate.isObject(error) ? Reflect.get(error, 'status') : undefined
    expect(status).toBe(expectedStatus)
  }
}

const makeListableKv = (): KVNamespace => {
  const store = new Map<string, string>()
  const kv = {
    get: async (key: string, options?: unknown): Promise<unknown> => {
      await Promise.resolve()
      const value = store.get(key)
      if (Predicate.isNullish(value)) {
        // oxlint-disable-next-line unicorn/no-null -- KVNamespace.get returns null for missing keys.
        return null
      }
      const wantsJson = options === 'json' || (Predicate.isObject(options) && Reflect.get(options, 'type') === 'json')
      return wantsJson ? JSON.parse(value) : value
    },
    put: async (key: string, value: string): Promise<void> => {
      await Promise.resolve()
      store.set(key, value)
    },
    delete: async (key: string): Promise<void> => {
      await Promise.resolve()
      store.delete(key)
    },
    list: async (opts?: { prefix?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean }> => {
      await Promise.resolve()
      const prefix = opts?.prefix ?? ''
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name }))
      return { keys, list_complete: true }
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Minimal listable KVNamespace stub for OAuth provider grant queries.
  return kv as unknown as KVNamespace
}

const seedBoundaryFixture = async (): Promise<BoundaryFixture> => {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES
      ('u-owner','owner@example.test','Owner',1),
      ('u-member','member@example.test','Member',1);
    INSERT INTO workspaces(id,name,slug,created_at) VALUES
      ('ws-a','Workspace A','ws-a',1),
      ('ws-b','Workspace B','ws-b',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES
      ('ws-a','u-owner','owner',1),
      ('ws-a','u-member','member',1);
    INSERT INTO projects(id,workspace_id,name,key,slug,created_at,updated_at) VALUES
      ('proj-granted','ws-a','Granted','GRN','granted',1,1),
      ('proj-hidden','ws-a','Hidden','HID','hidden',1,1);
    INSERT INTO user_groups(id,workspace_id,name,created_at) VALUES ('grp-a','ws-a','Members',1);
    INSERT INTO user_group_members(group_id,user_id,added_by,added_at) VALUES ('grp-a','u-member','u-owner',1);
    INSERT INTO group_project_grants(group_id,project_id,role) VALUES ('grp-a','proj-granted','member');
  `)
  const bearer = 'pk_ingress-boundary-token'
  const hash = await sha256Hex(bearer)
  database.sqlite
    .prepare(
      `INSERT INTO api_tokens(id,user_id,workspace_id,token_hash,name,scopes,created_at)
       VALUES('tok-a','u-owner','ws-a',?,'Scoped','["write"]',1)`,
    )
    .run(hash)
  const { KV, R2 } = createTestResources()
  const OAUTH_KV = makeListableKv()
  vi.spyOn(KV, 'put').mockResolvedValue(undefined)
  await OAUTH_KV.put(
    `grant:u-owner:${grantId}`,
    JSON.stringify({
      id: grantId,
      userId: 'u-owner',
      clientId: 'https://connector.example/client',
      scope: ['read'],
      metadata: { workspaceId: 'ws-a' },
      createdAt: grantCreatedAt,
      expiresAt: grantExpiresAt,
    }),
  )
  const baseEnv: CoreEnvironment = {
    DB: database.db,
    KV,
    OAUTH_KV,
    R2,
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    RATE_LIMIT_AUTH_MAX: '2',
    RATE_LIMIT_API_MAX: '2',
    RATE_LIMIT_WINDOW_SECS: `${rateWindowSecs}`,
  }
  const prodHandlers = makeApiCoreHandlers(Effect.succeed(baseEnv))
  const ownerHandlers = makeApiCoreHandlers(
    Effect.succeed({ ...baseEnv, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'owner@example.test' }),
  )
  const memberHandlers = makeApiCoreHandlers(
    Effect.succeed({ ...baseEnv, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'member@example.test' }),
  )
  const actors: Record<typeof Credential.Type, CoreActor> = {
    Anonymous: { requestUrl: 'https://api.test/api/issues', method: 'GET', bearer: 'pk_invalid-token' },
    HumanOwner: { requestUrl: 'https://api.test/api/issues', method: 'GET' },
    HumanMember: { requestUrl: 'https://api.test/api/issues', method: 'GET' },
    TokenWorkspaceA: { requestUrl: 'https://api.test/api/issues', method: 'GET', bearer },
  }
  const handlersFor = (cred: typeof Credential.Type): CoreHandlers => {
    if (cred === 'HumanOwner') {
      return ownerHandlers
    }
    if (cred === 'HumanMember') {
      return memberHandlers
    }
    return prodHandlers
  }
  return { actors, handlersFor, rateEpoch: initialEpoch }
}

const HTTP_UNAUTHORIZED = 401
const HTTP_FORBIDDEN = 403
const HTTP_NOT_FOUND = 404

const runAuthAndConsent = async (
  ctx: BoundaryFixture,
  action: typeof CoreAction.Type,
  expected: typeof CoreExpect.Type,
): Promise<void> => {
  if (action.name === 'authenticate') {
    const inv = ctx.handlersFor(action.params.cred).apiAuthenticate(ctx.actors[action.params.cred])
    if (expected.outcome === 'Authenticated') {
      const principal = await decodeReply(ApiPrincipal, inv)
      expect(Predicate.isNotNullish(principal.user.id)).toBe(true)
    } else {
      await expectReplyFailure(inv, HTTP_UNAUTHORIZED)
    }
    return
  }
  if (action.name === 'consentWorkspace') {
    const wsId = action.params.target === 'WorkspaceA' ? 'ws-a' : 'ws-b'
    const inv = ctx.handlersFor(action.params.cred).apiConsentWorkspace(ctx.actors[action.params.cred], wsId)
    if (expected.outcome === 'ConsentFound' || expected.outcome === 'ConsentMissing') {
      const opt = await decodeReply(ApiConsentWorkspace, inv)
      expect(Option.isSome(opt)).toBe(expected.outcome === 'ConsentFound')
    } else {
      await expectReplyFailure(inv, expected.outcome === 'Unauthorized' ? HTTP_UNAUTHORIZED : HTTP_FORBIDDEN)
    }
  }
}

const runRateLimit = async (
  ctx: BoundaryFixture,
  resetWindow: boolean,
  expected: typeof CoreExpect.Type,
): Promise<void> => {
  if (resetWindow) {
    ctx.rateEpoch = nextEpoch
  }
  const nowMs = baseNowMs + (ctx.rateEpoch - initialEpoch) * rateWindowSecs * msPerSecond
  const policy = {
    epoch: `${ctx.rateEpoch}`,
    nowMs: `${nowMs}`,
    authMax: '2',
    apiMax: '2',
    windowSecs: `${rateWindowSecs}`,
  }
  const handlers = ctx.handlersFor('HumanOwner')
  const limited = await decodeReply(
    RateLimitResult,
    handlers.apiCheckRateLimit({ ip: rateLimitIp, testPolicy: policy }),
  )
  expect(Option.isSome(limited)).toBe(expected.outcome === 'RateLimited')
  if (expected.outcome === 'Allowed') {
    const count = await decodeReply(
      Schema.Number,
      handlers.apiBumpRateCounter({
        key: `formal-counter-${ctx.rateEpoch}`,
        windowSecs: rateWindowSecs,
        testPolicy: policy,
      }),
    )
    expect(count).toBe(expected.rateCount)
  }
}

const runResolveProject = async (
  ctx: BoundaryFixture,
  params: { cred: typeof Credential.Type; target: typeof ProjectTarget.Type; visibleOnly: boolean },
  expected: typeof CoreExpect.Type,
): Promise<void> => {
  const key = params.target === 'GrantedProject' ? 'GRN' : 'HID'
  const actor = ctx.actors[params.cred]
  const handlers = ctx.handlersFor(params.cred)
  const inv = params.visibleOnly
    ? handlers.apiResolveVisibleProjectIdParam(actor, 'ws-a', key)
    : handlers.apiResolveProjectIdParam(actor, 'ws-a', key)
  if (expected.outcome === 'ProjectResolved') {
    const id = await decodeReply(ApiResults.apiResolveProjectIdParam, inv)
    expect(id).toBe(params.target === 'GrantedProject' ? 'proj-granted' : 'proj-hidden')
  } else if (expected.outcome === 'ProjectHiddenObfuscated') {
    const id = await decodeReply(ApiResults.apiResolveVisibleProjectIdParam, inv)
    expect(id).not.toBe('proj-hidden')
  } else {
    await expectReplyFailure(inv, HTTP_UNAUTHORIZED)
  }
}

const runResolveAndRate = async (
  ctx: BoundaryFixture,
  action: typeof CoreAction.Type,
  expected: typeof CoreExpect.Type,
): Promise<void> => {
  if (action.name === 'resolveWorkspace') {
    const wsId = action.params.target === 'WorkspaceA' ? 'ws-a' : 'ws-b'
    const inv = ctx
      .handlersFor(action.params.cred)
      .apiResolveWorkspace(ctx.actors[action.params.cred], { kind: 'id', value: wsId })
    if (expected.outcome === 'WorkspaceResolved') {
      const ws = await decodeReply(ResolvedWorkspaceSchema, inv)
      expect(ws.id).toBe(wsId)
    } else {
      await expectReplyFailure(inv, expected.outcome === 'Unauthorized' ? HTTP_UNAUTHORIZED : HTTP_FORBIDDEN)
    }
    return
  }
  if (action.name === 'resolveProject') {
    await runResolveProject(ctx, action.params, expected)
    return
  }
  if (action.name === 'checkRateLimit') {
    await runRateLimit(ctx, action.params.resetWindow, expected)
  }
}

const grantFailureStatus: Partial<Record<typeof Outcome.Type, number>> = {
  Unauthorized: HTTP_UNAUTHORIZED,
  Forbidden: HTTP_FORBIDDEN,
  NotFound: HTTP_NOT_FOUND,
}

const runConnectorGrant = async (
  ctx: BoundaryFixture,
  action: { cred: typeof Credential.Type; revoke: boolean },
  expected: typeof CoreExpect.Type,
): Promise<void> => {
  const actor = ctx.actors[action.cred]
  const handlers = ctx.handlersFor(action.cred)
  const inv = action.revoke
    ? handlers.apiRevokeConnectorGrant(actor, 'ws-a', grantId)
    : handlers.apiListConnectorGrants(actor, 'ws-a')
  if (expected.outcome === 'GrantListed') {
    const grants = await decodeReply(ApiResults.apiListConnectorGrants, inv)
    expect(grants).toHaveLength(expected.grantState === 'Active' ? oneGrant : zeroGrants)
    return
  }
  if (expected.outcome === 'GrantRevoked') {
    const res = await decodeReply(ApiResults.apiRevokeConnectorGrant, inv)
    expect(res.ok).toBe(true)
    return
  }
  await expectReplyFailure(inv, grantFailureStatus[expected.outcome] ?? HTTP_NOT_FOUND)
}

const resetFixture = (): void => {
  Iterable.forEach(databases.splice(firstIndex), (db) => {
    db.close()
  })
  resetAuthCachesForTests()
}

describe('CoreIngressBoundary FSL conformance replay (Core API SQLite)', () => {
  afterEach(resetFixture)
  const traces = loadTraces()

  test.each(traces)('$name', async (trace) => {
    const ctx = await seedBoundaryFixture()
    await runInOrder(trace.steps, async ({ action, expect: expected }) => {
      if (action.name === 'authenticate' || action.name === 'consentWorkspace') {
        await runAuthAndConsent(ctx, action, expected)
      } else if (action.name === 'connectorGrant') {
        await runConnectorGrant(ctx, action.params, expected)
      } else {
        await runResolveAndRate(ctx, action, expected)
      }
    })
  })
})
