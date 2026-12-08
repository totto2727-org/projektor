import { afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Iterable, Effect, Schema } from 'effect'

import { ApiUserBootstrap } from '#contracts/api-auth.ts'
import { ApiConsentWorkspace, ApiRealtimeSnapshot } from '#contracts/api-public.ts'
import { ApiResults } from '#contracts/api-results.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import type { CoreActor } from '#core/authorization.ts'
import { decodeCoreReply } from '#core/client.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'
import { createTestResources } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { makeApiIdentityHandlers } from './identity-operations.ts'
import { makeApiPublicHandlers } from './public-operations.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

const fixture = async function fixture(): Promise<
  ReturnType<typeof createTestDatabase> & {
    actor: CoreActor
    env: CoreEnvironment
    handlers: ReturnType<typeof makeApiIdentityHandlers<never>> & ReturnType<typeof makeApiPublicHandlers<never>>
  }
> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES('u','u@example.test','User',1);
    INSERT INTO workspaces(id,name,slug,created_at) VALUES('w','Workspace','workspace',1),('other','Other','other',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('w','u','owner',1),('other','u','owner',1);
  `)
  const bearer = 'pk_api-boundary-regression'
  const hash = await runTestEffect(sha256Hex(bearer))
  database.sqlite
    .prepare(`INSERT INTO api_tokens(id,user_id,workspace_id,token_hash,name,scopes,created_at)
    VALUES('token','u','w',?,'Test','["write"]',1)`)
    .run(hash)
  const { KV, OAUTH_KV, R2 } = createTestResources()
  // Discard cache writes so every identity check observes current database authorization.
  vi.spyOn(KV, 'put').mockResolvedValue(undefined)
  const env: CoreEnvironment = {
    DB: database.db,
    KV,
    OAUTH_KV,
    R2,
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
  }
  const actor: CoreActor = { requestUrl: 'https://api.test/api/workspaces', method: 'GET', bearer }
  const source = Effect.succeed(env)
  const handlers = { ...makeApiIdentityHandlers(source), ...makeApiPublicHandlers(source) }
  return { ...database, actor, env, handlers }
}
const reply = async function reply<S extends Schema.Top & Readonly<{ DecodingServices: never }>>(
  schema: S,
  invocation: Effect.Effect<string, never, CorePlatformServices>,
): Promise<S['Type']> {
  return runTestEffect(decodeCoreReply(schema, invocation))
}

const resetFixture = (): void => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
  resetAuthCachesForTests()
}

describe('covers API Core authorization and presentation boundaries', () => {
  afterEach(resetFixture)

  test('filters both workspace catalogs and auth bootstrap by the original credential audience', async () => {
    const testFixture = await fixture()
    const workspaces = await reply(
      ApiResults.apiListWorkspaces,
      testFixture.handlers.apiListWorkspaces(testFixture.actor),
    )

    expect(workspaces.map((workspace) => workspace.id)).toStrictEqual(['w'])
    expect(workspaces[0]).toHaveProperty('createdAt')

    const bootstrap = await reply(ApiUserBootstrap, testFixture.handlers.apiUserBootstrap(testFixture.actor))

    expect(bootstrap.workspaces.map((workspace) => workspace.id)).toStrictEqual(['w'])
  })

  test('does not let a workspace credential mint an unconfined workspace', async () => {
    const testFixture = await fixture()

    await expect(
      reply(
        ApiResults.apiCreateWorkspace,
        testFixture.handlers.apiCreateWorkspace(testFixture.actor, { name: 'New', slug: 'new' }),
      ),
    ).rejects.toMatchObject({ status: 403 })
    expect(testFixture.sqlite.prepare("SELECT id FROM workspaces WHERE slug='new'").get()).toBeUndefined()
  })

  test('enforces read capability independently on global catalogs and auth bootstrap', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec("UPDATE api_tokens SET scopes='[]' WHERE id='token'")

    await expect(
      reply(ApiResults.apiListWorkspaces, testFixture.handlers.apiListWorkspaces(testFixture.actor)),
    ).rejects.toMatchObject({
      status: 403,
    })
    await expect(
      reply(ApiUserBootstrap, testFixture.handlers.apiUserBootstrap(testFixture.actor)),
    ).rejects.toMatchObject({
      status: 403,
    })
  })
})

describe('covers API Core authorization and presentation boundaries (continued)', () => {
  afterEach(resetFixture)

  test('authenticates before revealing whether a target workspace exists', async () => {
    expect.hasAssertions()

    const testFixture = await fixture()
    const unauthorized = { ...testFixture.actor, bearer: 'invalid' }
    await runInOrder(['w', 'missing'], async (value): Promise<void> => {
      await expect(
        reply(Schema.Unknown, testFixture.handlers.apiResolveWorkspace(unauthorized, { kind: 'id', value })),
      ).rejects.toMatchObject({ status: 401 })
    })
  })

  test('does not authorize OAuth consent with an API token even when its owner is a workspace owner', async () => {
    const testFixture = await fixture()

    await expect(
      reply(ApiConsentWorkspace, testFixture.handlers.apiConsentWorkspace(testFixture.actor, 'w')),
    ).rejects.toMatchObject({
      status: 403,
    })
  })

  test('rechecks live socket membership and credential revocation on every visibility request', async () => {
    const testFixture = await fixture()

    await expect(
      reply(ApiRealtimeSnapshot, testFixture.handlers.apiRealtimeSnapshot(testFixture.actor, 'w')),
    ).resolves.toMatchObject({
      role: 'owner',
      userId: 'u',
    })

    testFixture.sqlite.exec("UPDATE workspace_members SET role='viewer' WHERE workspace_id='w'")

    await expect(
      reply(ApiRealtimeSnapshot, testFixture.handlers.apiRealtimeSnapshot(testFixture.actor, 'w')),
    ).resolves.toMatchObject({
      role: 'viewer',
    })

    testFixture.sqlite.exec("DELETE FROM workspace_members WHERE workspace_id='w'")

    await expect(
      reply(ApiRealtimeSnapshot, testFixture.handlers.apiRealtimeSnapshot(testFixture.actor, 'w')),
    ).rejects.toMatchObject({
      status: 403,
    })

    testFixture.sqlite.exec("DELETE FROM api_tokens WHERE id='token'")

    await expect(
      reply(ApiRealtimeSnapshot, testFixture.handlers.apiRealtimeSnapshot(testFixture.actor, 'w')),
    ).rejects.toMatchObject({
      status: 401,
    })
  })
})

describe('membership at OAuth consent', () => {
  afterEach(resetFixture)

  test('encodes missing membership without disclosing whether a workspace exists', async () => {
    const testFixture = await fixture()
    testFixture.env.ENVIRONMENT = 'development'
    testFixture.env.DEV_USER_EMAIL = 'u@example.test'
    testFixture.sqlite.exec("INSERT INTO workspaces(id,name,slug,created_at) VALUES('private','Private','private',1)")
    const actor: CoreActor = { requestUrl: 'https://api.test/oauth/authorize', method: 'GET' }
    const lookup = async (id: string): Promise<unknown> =>
      reply(Schema.Unknown, testFixture.handlers.apiConsentWorkspace(actor, id))
    const membership = await lookup('w')

    expect(membership).toHaveProperty('_tag', 'Some')
    expect(membership).toHaveProperty('value', expect.objectContaining({ name: 'Workspace', role: 'owner' }))

    const unavailable = await lookup('private')

    expect(unavailable).toHaveProperty('_tag', 'None')
    await expect(lookup('missing')).resolves.toStrictEqual(unavailable)
  })
})
