import { afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Iterable } from 'effect'
import type { Effect } from 'effect'

import { sha256Hex } from '#contracts/sha256.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { resolveCorePrincipal as principalEffect, resolveCoreServiceCtx as serviceCtxEffect } from './authorization.ts'
import type { CoreActor } from './authorization.ts'
import type { CoreEnvironment } from './environment.ts'

const resolveCorePrincipal = async (
  ...args: Parameters<typeof principalEffect>
): Promise<Effect.Success<ReturnType<typeof principalEffect>>> => runTestEffect(principalEffect(...args))
const resolveCoreServiceCtx = async (
  ...args: Parameters<typeof serviceCtxEffect>
): Promise<Effect.Success<ReturnType<typeof serviceCtxEffect>>> => runTestEffect(serviceCtxEffect(...args))

const databases: ReturnType<typeof createTestDatabase>[] = []

const fixture = async function fixture(): Promise<
  ReturnType<typeof createTestDatabase> & {
    actor: CoreActor
    env: CoreEnvironment
    waitUntil: ReturnType<typeof vi.fn<(promise: Promise<unknown>) => void>>
  }
> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1),('other','Other','other',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','member',1),('other','u','owner',1);
  `)
  const bearer = 'pk_core-regression'
  const hash = await runTestEffect(sha256Hex(bearer))
  database.sqlite
    .prepare(`INSERT INTO api_tokens (id, user_id, workspace_id, token_hash, name, scopes, created_at)
    VALUES ('t', 'u', 'w', ?, 'Core test', '["write"]', 1)`)
    .run(hash)
  const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
  const env: CoreEnvironment = {
    DB: database.db,
    KV: inMemoryKV(),
    OAUTH_KV: inMemoryKV(),
    R2: inMemoryR2(),
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    invocation: { waitUntil },
  }
  const actor: CoreActor = { requestUrl: 'https://api.test/api/issues', method: 'POST', bearer }
  return { ...database, actor, env, waitUntil }
}

const closeFixtureDatabases = (): void => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
  resetAuthCachesForTests()
}

describe('core persistent authorization', () => {
  afterEach(closeFixtureDatabases)

  test('rechecks membership and role for each named domain operation', async () => {
    const testFixture = await fixture()
    const first = await resolveCoreServiceCtx(
      testFixture.actor,
      { workspaceId: 'w', requiredCapability: 'write' },
      testFixture.env,
    )

    expect(first).toMatchObject({
      auth: { kind: 'agent', method: 'pk' },
      role: 'member',
      userId: 'u',
      workspaceId: 'w',
    })

    testFixture.sqlite.exec("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = 'w'")
    const result = await resolveCoreServiceCtx(
      testFixture.actor,
      { workspaceId: 'w', requiredCapability: 'read' },
      testFixture.env,
    )

    expect(result.role).toBe('viewer')

    testFixture.sqlite.exec("DELETE FROM workspace_members WHERE workspace_id = 'w'")

    await expect(
      resolveCoreServiceCtx(testFixture.actor, { workspaceId: 'w', requiredCapability: 'read' }, testFixture.env),
    ).rejects.toMatchObject({
      status: 403,
    })
  })

  test('rechecks token revocation and current scope rather than trusting a prior principal', async () => {
    const testFixture = await fixture()
    await resolveCoreServiceCtx(testFixture.actor, { workspaceId: 'w', requiredCapability: 'write' }, testFixture.env)
    testFixture.sqlite.exec(`UPDATE api_tokens SET scopes = '["read"]' WHERE id = 't'`)

    await expect(
      resolveCoreServiceCtx(testFixture.actor, { workspaceId: 'w', requiredCapability: 'write' }, testFixture.env),
    ).rejects.toMatchObject({
      status: 403,
    })

    testFixture.sqlite.exec("DELETE FROM api_tokens WHERE id = 't'")

    await expect(
      resolveCoreServiceCtx(testFixture.actor, { workspaceId: 'w', requiredCapability: 'read' }, testFixture.env),
    ).rejects.toMatchObject({
      status: 401,
    })
  })

  test('confines a workspace token even when the user owns another workspace', async () => {
    const testFixture = await fixture()

    await expect(
      resolveCoreServiceCtx(testFixture.actor, { workspaceId: 'other', requiredCapability: 'read' }, testFixture.env),
    ).rejects.toMatchObject({
      status: 403,
    })
  })

  test('rejects expired credentials before domain execution', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec('UPDATE api_tokens SET expires_at = 1')

    await expect(resolveCorePrincipal(testFixture.actor, testFixture.env)).rejects.toMatchObject({
      message: 'Token expired',
      status: 401,
    })
  })
})

describe('core identity proof and lifecycle', () => {
  afterEach(closeFixtureDatabases)

  test('preserves provider OAuth workspace, scope, grant and agent confinement', async () => {
    const testFixture = await fixture()
    const actor: CoreActor = {
      requestUrl: 'https://api.test/mcp/w',
      method: 'POST',
      bearer: 'u:grant:secret',
      verifiedOauthGrant: {
        userId: 'u',
        email: 'u@example.test',
        name: 'User',
        workspaceId: 'w',
        scopes: ['projektor:read'],
        clientId: 'client',
      },
    }
    const principal = await resolveCorePrincipal(actor, testFixture.env)

    expect(principal).toMatchObject({
      auth: { clientId: 'client', credentialId: 'grant', kind: 'agent', method: 'oauth' },
      tokenScopes: ['read'],
      tokenWorkspaceId: 'w',
    })
    await expect(
      resolveCoreServiceCtx(actor, { workspaceId: 'w', requiredCapability: 'write' }, testFixture.env),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveCoreServiceCtx(actor, { workspaceId: 'other', requiredCapability: 'read' }, testFixture.env),
    ).rejects.toMatchObject({ status: 403 })

    testFixture.sqlite.exec("DELETE FROM workspace_members WHERE workspace_id = 'w'")

    await expect(
      resolveCoreServiceCtx(actor, { workspaceId: 'w', requiredCapability: 'read' }, testFixture.env),
    ).rejects.toMatchObject({ status: 403 })
  })

  test('never falls back to development identity for a present invalid Access proof', async () => {
    const testFixture = await fixture()
    const env = { ...testFixture.env, ENVIRONMENT: 'development' as const, DEV_USER_EMAIL: 'dev@example.test' }

    await expect(resolveCorePrincipal({ ...testFixture.actor, accessJwt: 'invalid' }, env)).rejects.toMatchObject({
      status: 401,
    })
    expect(testFixture.sqlite.prepare("SELECT id FROM users WHERE email = 'dev@example.test'").get()).toBeUndefined()
  })

  test('keeps unauthenticated MCP challengeable when the development bypass is enabled', async () => {
    const testFixture = await fixture()
    const env = { ...testFixture.env, ENVIRONMENT: 'development' as const, DEV_USER_EMAIL: 'dev@example.test' }

    await expect(
      resolveCorePrincipal({ requestUrl: 'https://api.test/mcp/w', method: 'POST' }, env),
    ).rejects.toMatchObject({ status: 401 })
  })

  test('registers coarsened token audit work on the Core invocation lifecycle', async () => {
    const testFixture = await fixture()
    await resolveCorePrincipal(testFixture.actor, testFixture.env)

    expect(testFixture.waitUntil).toHaveBeenCalledOnce()

    await testFixture.waitUntil.mock.calls[0][0]
    await resolveCorePrincipal(testFixture.actor, testFixture.env)

    expect(testFixture.waitUntil).toHaveBeenCalledOnce()
  })
})
