import { describe, expect, onTestFinished, test, vi } from '@effect/vitest'
import { Effect, Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { ApiIdentity, ApiRequest, ApiWorkspaceContext } from '#api/http/request.ts'
import { authMiddleware } from '#api/middleware/auth.ts'
import { workspaceMiddleware } from '#api/middleware/workspace.ts'
import type { CoreActor, VerifiedApiOauthGrant } from '#contracts/api-auth.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { makeApiIdentityHandlers } from '#core/api/identity-operations.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { resetProvisioningCacheForTests } from '#services/commands/provisioning.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { ApiEnv } from '#types'
import { createTestDatabase } from '@/test/database.ts'

const PERSONAL_TOKEN = 'pat_wire-regression'
const WORKSPACE_TOKEN = 'pk_wire-regression'
const OAUTH_BEARER = 'user:grant:secret'
const URL = 'https://api.test/api/issues'

const verifiedOauthGrant = {
  userId: 'user',
  email: 'wire@example.test',
  name: 'User',
  workspaceId: 'bound',
  scopes: ['projektor:read'],
  clientId: 'client',
} satisfies typeof VerifiedApiOauthGrant.Type

const authenticatedWorkspace = authMiddleware(
  workspaceMiddleware(
    Effect.gen(function* () {
      const { principal } = yield* ApiIdentity
      const workspace = yield* ApiWorkspaceContext
      return HttpServerResponse.jsonUnsafe({ workspace: workspace.id, principal })
    }),
  ),
)

type Credential = Readonly<{ bearer: string; grant?: typeof VerifiedApiOauthGrant.Type }>

interface Fixture {
  authenticate: (actor: CoreActor) => Promise<string>
  request: (credential: Credential | undefined, workspace: string, method?: string) => Promise<Response>
}

const setup = async (environment: CoreEnvironment['ENVIRONMENT'] = 'production'): Promise<Fixture> => {
  const database = createTestDatabase()
  onTestFinished(() => {
    database.close()
    resetAuthCachesForTests()
    resetProvisioningCacheForTests()
  })
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('user','wire@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('bound','Bound','bound',1),('other','Other','other',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at)
      VALUES ('bound','user','owner',1),('other','user','owner',1);
  `)
  const personalHash = await runTestEffect(sha256Hex(PERSONAL_TOKEN))
  const workspaceHash = await runTestEffect(sha256Hex(WORKSPACE_TOKEN))
  database.sqlite
    .prepare(`INSERT INTO api_tokens (id,user_id,workspace_id,token_hash,name,scopes,created_at)
      VALUES ('personal','user',NULL,?,'Personal','["read"]',1),('workspace','user','bound',?,'Workspace','["read"]',1)`)
    .run(personalHash, workspaceHash)

  // Node substitutes only the transport and storage host; both named Core handlers and HTTP middleware are real.
  const coreEnv = {
    DB: database.db,
    ENVIRONMENT: environment,
    DEV_USER_EMAIL: 'wire@example.test',
    KV: { get: vi.fn<() => Promise<string>>().mockResolvedValue('1') },
  } as unknown as CoreEnvironment
  const handlers = makeApiIdentityHandlers(Effect.succeed(coreEnv))
  const binding = {
    apiAuthenticate: async (actor: CoreActor) => runTestEffect(handlers.apiAuthenticate(actor)),
    apiResolveWorkspace: async (actor: CoreActor, target: { kind: 'slug' | 'id'; value: string }) =>
      runTestEffect(handlers.apiResolveWorkspace(actor, target)),
  }
  const apiEnv = { CORE: binding } as unknown as ApiEnv
  const request = async (credential: Credential | undefined, workspace: string, method = 'GET'): Promise<Response> => {
    const headers = new Headers({ 'X-Workspace-Slug': workspace })
    if (Predicate.isNotNullish(credential)) {
      headers.set('Authorization', `Bearer ${credential.bearer}`)
    }
    const incoming = new Request(URL, { method, headers })
    const response = await runTestEffect(
      authenticatedWorkspace.pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Supply the synthetic API request and bindings for this authorization case.
        Effect.provideService(ApiRequest, {
          request: incoming,
          env: apiEnv,
          executionCtx: { props: credential?.grant },
        }),
      ),
    )
    return HttpServerResponse.toWeb(response)
  }
  return { authenticate: binding.apiAuthenticate, request }
}

describe('authenticated workspace reply', () => {
  test('omits both workspace keys for a personal token without broadening its scope', async () => {
    const fixture = await setup()
    const wire = await fixture.authenticate({ requestUrl: URL, method: 'GET', bearer: PERSONAL_TOKEN })

    expect(wire).not.toMatch(/"(?:tokenWorkspaceId|workspaceId)"/u)

    const credential = { bearer: PERSONAL_TOKEN }
    const memberWorkspace = await fixture.request(credential, 'other')

    expect(memberWorkspace.status).toBe(200)
    await expect(memberWorkspace.json()).resolves.toMatchObject({
      workspace: 'other',
      principal: { auth: { method: 'pat', scopes: ['read'] }, tokenScopes: ['read'] },
    })

    const unauthorizedWrite = await fixture.request(credential, 'other', 'POST')

    expect(unauthorizedWrite.status).toBe(403)
    await expect(unauthorizedWrite.json()).resolves.toStrictEqual({ error: "Token lacks 'write' scope" })
  })

  test('omits workspace and scope keys for a browser session governed by membership', async () => {
    const fixture = await setup('development')
    const wire = await fixture.authenticate({ requestUrl: URL, method: 'GET' })

    expect(wire).toContain('"method":"dev"')
    expect(wire).not.toMatch(/"(?:tokenWorkspaceId|workspaceId|tokenScopes)"/u)

    const anotherMemberWorkspace = await fixture.request(undefined, 'other', 'POST')

    expect(anotherMemberWorkspace.status).toBe(200)
    await expect(anotherMemberWorkspace.json()).resolves.toMatchObject({
      workspace: 'other',
      principal: { auth: { kind: 'human', method: 'dev' } },
    })
  })

  test.each([
    { method: 'pk', bearer: WORKSPACE_TOKEN },
    { method: 'oauth', bearer: OAUTH_BEARER, grant: verifiedOauthGrant },
  ])('preserves $method workspace confinement and read scope across HTTP and Core', async (credential) => {
    const fixture = await setup()
    const allowed = await fixture.request(credential, 'bound')

    expect(allowed.status).toBe(200)
    await expect(allowed.json()).resolves.toMatchObject({
      workspace: 'bound',
      principal: {
        auth: { method: credential.method, workspaceId: 'bound', scopes: ['read'] },
        tokenWorkspaceId: 'bound',
        tokenScopes: ['read'],
      },
    })

    const mismatch = await fixture.request(credential, 'other')

    expect(mismatch.status).toBe(403)
    await expect(mismatch.json()).resolves.toStrictEqual({ error: 'Forbidden' })

    const unauthorizedWrite = await fixture.request(credential, 'bound', 'POST')

    expect(unauthorizedWrite.status).toBe(403)
  })
})
